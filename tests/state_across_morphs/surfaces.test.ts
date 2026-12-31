import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { ContextMenuController } from "../../src/controllers/context_menu_controller";
import { DropdownController } from "../../src/controllers/dropdown_controller";
import { HoverCardController } from "../../src/controllers/hover_card_controller";
import { MenuController } from "../../src/controllers/menu_controller";
import { MenubarController } from "../../src/controllers/menubar_controller";
import { NavigationMenuController } from "../../src/controllers/navigation_menu_controller";
import { PopoverController } from "../../src/controllers/popover_controller";
import { TooltipController } from "../../src/controllers/tooltip_controller";
import { byId, query } from "../helpers/dom";
import { keyEvent, press, typeKey } from "../helpers/keyboard";
import { defineStateAcrossMorphs } from "../helpers/state_across_morphs";
import { disconnectAndStopApplication, reconnectKeepingFocus } from "../helpers/stimulus";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/** The attributes `names` of the element with `id`. */
const read = (id: string, ...names: string[]) => names.map((name) => byId(id).getAttribute(name));

/** Presses Escape where focus is, and says whether a layer consumed the press. */
const pressEscape = () => {
  const event = keyEvent("Escape");
  typeKey(document.activeElement ?? document, event);
  return event.defaultPrevented;
};

/** What a server renders of a surface: its `hidden`, its trigger's state and its identity. */
interface Rendered {
  readonly hidden?: string;
  readonly expanded?: string;
  readonly id?: string;
  readonly name?: string;
}

/** A component that shows and hides one surface from one trigger. */
interface Surface {
  readonly name: string;
  readonly identifier: string;
  readonly controller: ControllerConstructor & { readonly events?: readonly string[] };
  /** The component's content; `id` is the attribute of the surface. */
  readonly render: (rendered?: Rendered) => string;
  /** Opens it as the user does. */
  readonly act: () => void;
  /** Attributes of the trigger and the surface that follow from the state. */
  readonly derived: readonly (readonly [id: string, attribute: string])[];
  readonly opened: readonly (string | null)[];
  readonly closed: readonly (string | null)[];
  /** Whether the user can put focus inside the surface. */
  readonly focusable: boolean;
  /** Whether the trigger names the surface by its `id`, so that no surface is without one. */
  readonly paired?: boolean;
}

const SURFACES: readonly Surface[] = [
  {
    name: "dropdown",
    identifier: "stimeo--dropdown",
    controller: DropdownController,
    render: ({
      hidden = "hidden",
      expanded = "false",
      id = 'id="surface"',
      name = "Edit",
    } = {}) => `
      <button id="trigger" type="button" aria-expanded="${expanded}"
              data-stimeo--dropdown-target="trigger"
              data-action="stimeo--dropdown#toggle">${name}</button>
      <div ${id} ${hidden} data-stimeo--dropdown-target="menu">
        <button type="button">${name} for good</button>
      </div>`,
    act: () => byId("trigger").click(),
    derived: [
      ["trigger", "aria-expanded"],
      ["trigger", "aria-controls"],
    ],
    opened: ["true", "surface"],
    closed: ["false", "surface"],
    focusable: true,
  },
  {
    name: "menu",
    identifier: "stimeo--menu",
    controller: MenuController,
    render: ({
      hidden = "hidden",
      expanded = "false",
      id = 'id="surface"',
      name = "Edit",
    } = {}) => `
      <button id="trigger" type="button" aria-haspopup="menu" aria-expanded="${expanded}"
              data-stimeo--menu-target="trigger" data-action="stimeo--menu#toggle">${name}</button>
      <div ${id} role="menu" aria-label="${name}" ${hidden} data-stimeo--menu-target="menu">
        <button type="button" role="menuitem" tabindex="-1"
                data-stimeo--menu-target="item">${name} for good</button>
      </div>`,
    act: () => byId("trigger").click(),
    derived: [["trigger", "aria-expanded"]],
    opened: ["true"],
    closed: ["false"],
    focusable: true,
  },
  {
    name: "context-menu",
    identifier: "stimeo--context-menu",
    controller: ContextMenuController,
    render: ({ hidden = "hidden", expanded, id = 'id="surface"', name = "Edit" } = {}) => `
      <div id="trigger" tabindex="0" role="group" aria-label="${name}"
           ${expanded ? `data-state="${expanded}"` : ""} data-stimeo--context-menu-target="region"
           data-action="keydown->stimeo--context-menu#onRegionKeydown">Files</div>
      <div ${id} role="menu" aria-label="${name}" ${hidden} data-stimeo--context-menu-target="menu">
        <button type="button" role="menuitem" tabindex="-1"
                data-stimeo--context-menu-target="item">${name} for good</button>
      </div>`,
    act: () => {
      press(byId("trigger"), "ContextMenu");
    },
    derived: [
      ["trigger", "data-state"],
      ["surface", "style"],
    ],
    opened: ["open", "--stimeo--context-menu-x: 0px; --stimeo--context-menu-y: 0px;"],
    closed: ["closed", "--stimeo--context-menu-x: 0px; --stimeo--context-menu-y: 0px;"],
    focusable: true,
  },
  {
    name: "hover-card",
    identifier: "stimeo--hover-card",
    controller: HoverCardController,
    render: ({
      hidden = "hidden",
      expanded = "false",
      id = 'id="surface"',
      name = "Edit",
    } = {}) => `
      <button id="trigger" type="button" aria-expanded="${expanded}"
              data-stimeo--hover-card-target="trigger"
              data-action="press->stimeo--hover-card#open">${name}</button>
      <div ${id} ${hidden} data-stimeo--hover-card-target="card">
        <button type="button">${name} for good</button>
      </div>`,
    act: () => {
      byId("trigger").dispatchEvent(new Event("press"));
    },
    derived: [
      ["trigger", "aria-expanded"],
      ["surface", "data-state"],
    ],
    opened: ["true", "open"],
    closed: ["false", "closed"],
    focusable: true,
  },
  {
    name: "tooltip",
    identifier: "stimeo--tooltip",
    controller: TooltipController,
    render: ({ hidden = "hidden", id = 'id="surface"', name = "Edit" } = {}) => `
      <button id="trigger" type="button" data-stimeo--tooltip-target="trigger"
              data-action="press->stimeo--tooltip#show">${name}</button>
      <div ${id} role="tooltip" ${hidden}
           data-stimeo--tooltip-target="content">${name} for good</div>`,
    act: () => {
      byId("trigger").dispatchEvent(new Event("press"));
    },
    derived: [["surface", "data-state"]],
    opened: ["open"],
    closed: ["closed"],
    focusable: false,
  },
  {
    name: "navigation-menu",
    identifier: "stimeo--navigation-menu",
    controller: NavigationMenuController,
    render: ({ hidden = "hidden", expanded = "false", name = "Edit" } = {}) => `
      <button id="trigger" type="button" aria-expanded="${expanded}" aria-controls="surface"
              data-stimeo--navigation-menu-target="trigger"
              data-action="stimeo--navigation-menu#toggle">${name}</button>
      <div id="surface" ${hidden} data-stimeo--navigation-menu-target="panel">
        <button type="button">${name} for good</button>
      </div>`,
    act: () => byId("trigger").click(),
    derived: [["trigger", "aria-expanded"]],
    opened: ["true"],
    closed: ["false"],
    focusable: true,
    paired: true,
  },
  {
    name: "menubar",
    identifier: "stimeo--menubar",
    controller: MenubarController,
    render: ({ hidden = "hidden", expanded = "false", name = "Edit" } = {}) => `
      <button id="trigger" type="button" role="menuitem" aria-haspopup="menu"
              aria-expanded="${expanded}" aria-controls="surface"
              data-stimeo--menubar-target="top"
              data-action="stimeo--menubar#toggle">${name}</button>
      <div id="surface" role="menu" aria-label="${name}" ${hidden}
           data-stimeo--menubar-target="menu">
        <button type="button" role="menuitem" tabindex="-1"
                data-stimeo--menubar-target="item">${name} for good</button>
      </div>`,
    act: () => byId("trigger").click(),
    derived: [["trigger", "aria-expanded"]],
    opened: ["true"],
    closed: ["false"],
    focusable: true,
    paired: true,
  },
];

const OPEN_DELAYS = 'data-stimeo--hover-card-open-delay-value="0"';
const host = (content: string) => `<div id="host" HOST ${OPEN_DELAYS}>${content}</div>`;

const shows = ({ derived }: Surface) => [
  ...read("surface", "hidden"),
  ...derived.flatMap(([id, name]) => read(id, name)),
];

defineStateAcrossMorphs(
  SURFACES.map((surface) => ({
    name: surface.name,
    identifier: surface.identifier,
    controller: surface.controller,
    page: host(surface.render()),
    changed: host(surface.render({ hidden: 'hidden="until-found"' })),
    derived: host(surface.render({ expanded: "mixed" })),
    act: surface.act,
    shows: () => shows(surface),
    acted: [null, ...surface.opened],
    followed: ["", ...surface.closed],
    goesOn: () => {
      expect(pressEscape()).toBe(true);
      expect(read("surface", "hidden")).toEqual([""]);
      expect(pressEscape()).toBe(false);
    },
  })),
);

describe.each(SURFACES)("$name whose surface another state or item reaches", (surface) => {
  const { identifier, controller, render, act } = surface;
  let application: Application;
  const events: string[] = [];
  const report = (event: Event) => events.push(event.type.slice(identifier.length + 1));
  const page = (rendered?: Rendered) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = `${host(render(rendered)).replace("HOST", `data-controller="${identifier}"`)}
      <button id="outside" type="button">Outside</button>`;
    return root;
  };
  const start = async (rendered?: Rendered) => {
    document.body.replaceChildren(page(rendered));
    application = Application.start();
    application.register(identifier, controller);
    await tick();
    for (const name of controller.events ?? []) {
      document.addEventListener(`${identifier}:${name}`, report);
    }
  };
  const morph = async (rendered?: Rendered) => {
    morphElement(byId("page"), page(rendered));
    await tick();
  };
  const surfaceOf = (id: string) => query(`[id="${id}"]`);
  /** Expects the surface with `id` closed, in step with its trigger, and Escape free. */
  const expectClosed = (id = "surface") => {
    expect(surfaceOf(id).hasAttribute("hidden")).toBe(true);
    const state = byId("trigger").getAttribute("aria-expanded");
    if (state !== null) expect(state).toBe("false");
    expect(pressEscape()).toBe(false);
  };

  afterEach(() => {
    for (const name of controller.events ?? []) {
      document.removeEventListener(`${identifier}:${name}`, report);
    }
    events.length = 0;
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("stays closed while the server renders it open as before", async () => {
    await start({ hidden: "" });
    expectClosed();

    for (const _ of [1, 2]) await morph({ hidden: "" });

    expectClosed();
    expect(events).toEqual([]);
  });

  it("opens as the server does, and one Escape closes it", async () => {
    await start();
    const focused = document.activeElement;

    await morph({ hidden: "" });

    // No pointer or key gave the server's opening a coordinate, which a context menu shows last.
    expect(shows(surface).slice(0, 2)).toEqual([null, surface.opened[0]]);
    expect(document.activeElement).toBe(focused);
    expect(events).toEqual([]);
    expect(pressEscape()).toBe(true);
    expectClosed();
    expect(events).toEqual(["close"]);
  });

  it.skipIf(surface.paired)("reports the close of what the server opens for another", async () => {
    await start();
    act();
    await tick();
    await morph({ id: 'id="other"' });
    expectClosed("other");
    events.length = 0;

    await morph({ id: 'id="other"', hidden: "" });

    expect(surfaceOf("other").hasAttribute("hidden")).toBe(false);
    expect(pressEscape()).toBe(true);
    expectClosed("other");
    expect(events).toEqual(["close"]);
  });

  it("gives up its place on the Escape stack where a morph closes it", async () => {
    await start();
    act();
    await tick();
    events.length = 0;

    await morph({ hidden: 'hidden="until-found"' });

    expectClosed();
    expect(events).toEqual([]);
  });

  it.runIf(surface.focusable)("moves focus out of what a morph closes", async () => {
    await start();
    act();
    await tick();
    query("button", surfaceOf("surface")).focus();

    await morph({ hidden: 'hidden="until-found"' });

    expect(document.activeElement).toBe(byId("trigger"));
    expectClosed();
  });

  it.runIf(surface.focusable)("moves focus out of what the page shows as it starts", async () => {
    document.body.replaceChildren(page({ hidden: "" }));
    query("button", surfaceOf("surface")).focus();

    application = Application.start();
    application.register(identifier, controller);
    await tick();

    expect(document.activeElement).toBe(byId("trigger"));
    expectClosed();
  });

  it.skipIf(surface.paired)(
    "starts closed at every morph where nothing tells its item",
    async () => {
      await start({ id: "" });
      const opened = () => query("[hidden], [data-state=open], #trigger + *").hidden;
      for (const _ of [1, 2]) {
        act();
        await tick();
        events.length = 0;

        await morph({ id: "" });

        expect(opened()).toBe(true);
        expect(pressEscape()).toBe(false);
        expect(events).toEqual([]);
      }
    },
  );

  it
    .skipIf(surface.paired)
    .each<[string, (departed: Element, arrived: Element) => void | Promise<void>]>([
      ["in one task", (departed, arrived) => departed.replaceWith(arrived)],
      [
        "after a while without one",
        async (departed, arrived) => {
          departed.remove();
          await tick();
          byId("host").append(arrived);
        },
      ],
      [
        "ahead of it",
        async (departed, arrived) => {
          departed.before(arrived);
          await tick();
          departed.remove();
        },
      ],
      [
        "as the component moves",
        (departed, arrived) => {
          document.body.append(byId("host"));
          departed.replaceWith(arrived);
        },
      ],
    ])("starts another item's surface closed %s", async (_, replace) => {
    await start();
    act();
    await tick();
    events.length = 0;
    const arrived = query("#surface", page());
    arrived.id = "other";

    await replace(byId("surface"), arrived);
    await tick();

    expectClosed("other");
    expect(events).toEqual([]);
    act();
    await tick();
    expect(arrived.hidden).toBe(false);
    expect(events).toEqual(["open"]);
    expect(pressEscape()).toBe(true);
  });

  it.skipIf(surface.paired)("leaves shown what the page shows of another item's", async () => {
    await start();
    act();
    await tick();
    const arrived = query("#surface", page());
    arrived.id = "other";
    byId("surface").replaceWith(arrived);
    await tick();
    expect(arrived.hidden).toBe(true);
    arrived.hidden = false;

    byId("trigger").replaceWith(query("#trigger", page()));
    const behind = query("#surface", page());
    behind.id = "behind";
    arrived.after(behind);
    await tick();

    expect(arrived.hidden).toBe(false);
    const state = byId("trigger").getAttribute("aria-expanded");
    if (state !== null) expect(state).toBe("true");
  });

  it("stays closed where the page closed it before the same item comes", async () => {
    await start();
    act();
    await tick();
    byId("surface").hidden = true;

    byId("surface").replaceWith(query("#surface", page()));
    await tick();

    expectClosed();
  });

  it.each(
    [["surface"], ["trigger"], ["surface", "trigger"]].flatMap((ids) =>
      ["false", "true"].flatMap((expanded) =>
        [false, true].map((isOpened) => [ids, expanded, isOpened] as const),
      ),
    ),
  )(
    "follows the server once a stream has put %s there (expanded %s, opened %s)",
    async (...given) => {
      const [ids, expanded, isOpened] = given;
      await start();
      if (isOpened) act();
      await tick();
      for (const id of ids) byId(id).replaceWith(query(`#${id}`, page()));
      await tick();
      const isOpen = !byId("surface").hidden;
      if (!isOpened) expect(isOpen).toBe(false);
      await morph();
      expect(byId("surface").hidden).toBe(!isOpen);
      if (isOpen) expect(pressEscape()).toBe(true);
      events.length = 0;

      for (const _ of [1, 2]) {
        await morph({ hidden: "", expanded });
        expect(byId("surface").hidden).toBe(false);
        expect(byId("trigger").getAttribute("aria-expanded") ?? "true").toBe("true");
      }
      await morph();

      expectClosed();
      expect(events).toEqual([]);
    },
  );

  it("follows the server where the same morph moves the component", async () => {
    document.body.replaceChildren(page());
    byId("page").insertAdjacentHTML("beforeend", '<div id="away"></div>');
    application = Application.start();
    application.register(identifier, controller);
    await tick();
    act();
    await tick();
    const rendered = page({ hidden: 'hidden="until-found"' });
    rendered.insertAdjacentHTML("beforeend", '<div id="away"></div>');
    query("#away", rendered).append(query("#host", rendered));

    morphElement(byId("page"), rendered);
    await tick();

    expect(byId("away").contains(byId("host"))).toBe(true);
    expectClosed();
  });

  it.skipIf(surface.paired)("goes on where the same item comes as it moves", async () => {
    await start();
    act();
    await tick();
    const arrived = query("#surface", page());

    document.body.append(byId("host"));
    byId("surface").replaceWith(arrived);
    await tick();

    expect(arrived.hidden).toBe(false);
    expect(pressEscape()).toBe(true);
    expect(arrived.hidden).toBe(true);
  });

  it.skipIf(surface.paired)("goes on where the same item comes back", async () => {
    await start();
    act();
    await tick();
    events.length = 0;
    const arrived = query("#surface", page());

    byId("surface").remove();
    await tick();
    byId("trigger").after(arrived);
    await tick();

    expect(shows(surface)).toEqual([null, ...surface.opened]);
    expect(events).toEqual([]);
    expect(pressEscape()).toBe(true);
  });

  it.skipIf(surface.paired)("opens for whichever comes where the user opens it again", async () => {
    await start();
    act();
    await tick();
    byId("surface").remove();
    await tick();
    const arrived = query("#surface", page());
    arrived.id = "other";

    // The same act closes some of them and leaves the others open for Escape.
    act();
    pressEscape();
    act();
    await tick();
    byId("trigger").after(arrived);
    await tick();

    expect(arrived.hidden).toBe(false);
    expect(pressEscape()).toBe(true);
    expect(arrived.hidden).toBe(true);
  });

  it.skipIf(surface.paired)("takes a morph with no surface left", async () => {
    await start();
    byId("surface").remove();
    await tick();
    const rendered = page();
    query("#surface", rendered).remove();

    morphElement(byId("page"), rendered);
    await tick();

    expect(document.getElementById("surface")).toBeNull();
    expect(byId("host").isConnected).toBe(true);
    expect(pressEscape()).toBe(false);
  });

  it("holds nothing once it has left the page", async () => {
    await start();
    act();
    await tick();

    byId("host").remove();
    await tick();

    expect(pressEscape()).toBe(false);
  });
});

/** The rows a server renders before and after, by the name of their item. */
describe.each(SURFACES.filter(({ paired }) => !paired))(
  "$name in the rows of a list",
  ({ identifier, controller, render, act }) => {
    let application: Application;
    /** Every row has a component of its own; only the ids of its surface tell the items apart. */
    const list = (names: string, identified: boolean) => {
      const rows = document.createElement("ul");
      rows.id = "list";
      rows.innerHTML = [...names]
        .map((name) => {
          const [row, id] = identified ? [`id="row-${name}"`, `id="surface-${name}"`] : ["", ""];
          const content = render({ id, name }).replace(
            'id="trigger"',
            identified ? `id="trigger-${name}"` : "",
          );
          return `<li ${row}><h3>${name}</h3>
          <div data-controller="${identifier}" ${OPEN_DELAYS}>${content}</div></li>`;
        })
        .join("");
      return rows;
    };
    const shown = () =>
      [...byId("list").children].map((row) => [
        query("h3", row).textContent,
        !query("[data-controller] > :last-child", row).hidden,
      ]);

    afterEach(() => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = "";
    });

    describe.each([
      ["the server renders them again", "ABC", "ABC"],
      ["the first one goes", "ABC", "BC"],
      ["two change places", "ABC", "BAC"],
      ["another comes first", "ABC", "ZABC"],
      ["the only one comes again", "A", "A"],
      ["the only one gives way to another", "A", "B"],
    ])("where %s", (_, before, after) => {
      it.each([
        ["keeps the state of the item it is in with an id", true],
        ["starts closed without one", false],
      ])("%s", async (_, identified) => {
        document.body.replaceChildren(list(before, identified));
        application = Application.start();
        application.register(identifier, controller);
        await tick();
        const trigger = query("[data-controller] > :first-child");
        trigger.id = "trigger";
        act();
        await tick();
        if (identified) trigger.id = "trigger-A";
        else trigger.removeAttribute("id");
        expect(shown()[0]).toEqual(["A", true]);

        morphElement(byId("list"), list(after, identified));
        await tick();

        expect(shown()).toEqual([...after].map((name) => [name, identified && name === "A"]));
      });
    });
  },
);

describe.each<Pick<Surface, "name" | "identifier" | "controller" | "render" | "act">>([
  // The trigger of a tooltip shows no state.
  ...SURFACES.filter(({ name, paired }) => !paired && name !== "tooltip"),
  {
    name: "popover",
    identifier: "stimeo--popover",
    controller: PopoverController,
    render: () => `
      <button id="trigger" type="button" aria-expanded="false" data-stimeo--popover-target="trigger"
              data-action="stimeo--popover#toggle">Edit</button>
      <div id="surface" hidden data-stimeo--popover-target="panel">For good</div>`,
    act: () => byId("trigger").click(),
  },
])("$name whose surface a morph renders in another one", (component) => {
  const { identifier, controller, render, act } = component;
  /** Two components, of which the one named `at` has the surface. Nothing names the triggers. */
  const page = (at: string) => {
    const root = document.createElement("main");
    root.id = "page";
    for (const name of ["one", "two"]) {
      const element = document.createElement("div");
      element.id = name;
      element.dataset.controller = identifier;
      element.setAttribute("data-stimeo--hover-card-open-delay-value", "0");
      element.innerHTML = render().replace('id="trigger"', "");
      if (name !== at) query("#surface", element).remove();
      root.append(element);
    }
    return root;
  };
  const states = () => {
    const trigger = query("#two > :first-child");
    return ["aria-expanded", "data-state"].map((name) => trigger.getAttribute(name));
  };

  it("leaves that one closed once it is back where the user opened it", async () => {
    document.body.replaceChildren(page("one"));
    const application = Application.start();
    onTestFinished(() => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = "";
    });
    application.register(identifier, controller);
    await tick();
    const closed = states();
    const trigger = query("#one > :first-child");
    trigger.id = "trigger";
    act();
    await tick();
    trigger.removeAttribute("id");
    expect(byId("surface").hidden).toBe(false);

    for (const [at, isHidden] of [
      ["two", true],
      ["one", false],
    ] as const) {
      morphElement(byId("page"), page(at));
      await tick();
      expect(byId(at).contains(byId("surface"))).toBe(true);
      expect(byId("surface").hidden).toBe(isHidden);
      expect(states()).toEqual(closed);
    }
  });
});

describe.each([
  [
    "hover-card",
    "stimeo--hover-card",
    HoverCardController,
    "open",
    "focusin->stimeo--hover-card#open",
  ],
  ["tooltip", "stimeo--tooltip", TooltipController, "show", "focusin->stimeo--tooltip#show"],
] as const)("%s that moves while open", (name, identifier, controller, action, focused) => {
  let application: Application;
  const surface = SURFACES.find((candidate) => candidate.name === name) as Surface;
  const start = async () => {
    document.body.innerHTML = `<div id="first">${host(surface.render()).replace(
      "HOST",
      `data-controller="${identifier}"`,
    )}</div><div id="second"></div>`;
    byId("trigger").setAttribute("data-action", focused);
    application = Application.start();
    application.register(identifier, controller);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("closes where the move took the focus that opened it", async () => {
    await start();
    byId("trigger").focus();
    await tick();
    expect(byId("surface").hidden).toBe(false);

    // Taking the element out drops focus without an event the component hears.
    byId("second").append(byId("host"));
    await tick();

    expect(byId("surface").hidden).toBe(true);
    expect(pressEscape()).toBe(false);
  });

  it("stays open where the focus that opened it came along", async () => {
    await start();
    byId("trigger").focus();
    await tick();
    const instance = application.getControllerForElementAndIdentifier(byId("host"), identifier);
    if (!instance) throw new Error("Expected a mounted component");

    reconnectKeepingFocus(instance);
    await tick();

    expect(byId("surface").hidden).toBe(false);
    expect(pressEscape()).toBe(true);
  });

  it("stays open where the page opened it", async () => {
    await start();
    const instance = application.getControllerForElementAndIdentifier(byId("host"), identifier);
    (instance as unknown as Record<string, () => void>)[action]?.();
    await tick();
    expect(byId("surface").hidden).toBe(false);

    byId("second").append(byId("host"));
    await tick();

    expect(byId("surface").hidden).toBe(false);
    expect(pressEscape()).toBe(true);
  });

  it("still goes with a scroll after the move", async () => {
    await start();
    byId("host").setAttribute(`data-${identifier}-close-on-scroll-value`, "true");
    const instance = application.getControllerForElementAndIdentifier(byId("host"), identifier);
    (instance as unknown as Record<string, () => void>)[action]?.();
    // The change of the Value is delivered before the move, so that it is not what answers it.
    await tick();
    byId("second").append(byId("host"));
    await tick();
    expect(byId("surface").hidden).toBe(false);

    window.dispatchEvent(new Event("scroll"));

    expect(byId("surface").hidden).toBe(true);
  });
});

/** Two pairs of a bar, of which one at a time is open, whose triggers can go without an `id`. */
describe.each([
  ["navigation-menu", NavigationMenuController, "trigger", "panel"],
  ["menubar", MenubarController, "top", "menu"],
] as const)("%s with several pairs", (name, controller, head, body) => {
  let application: Application;
  const identifier = `stimeo--${name}`;
  const page = (open = "", identified = true) => {
    const bar = document.createElement("div");
    bar.id = "bar";
    bar.setAttribute("data-controller", identifier);
    bar.innerHTML = ["one", "two", "three"]
      .map(
        (key) => `
          <button ${identified ? `id="to-${key}"` : ""} type="button" role="menuitem"
                  aria-expanded="${open === key}" aria-controls="${key}"
                  data-${identifier}-target="${head}" data-action="${identifier}#toggle"></button>
          <div id="${key}" role="menu" ${open === key ? "" : "hidden"}
               data-${identifier}-target="${body}">
            <button type="button" role="menuitem" tabindex="-1">${key}</button>
          </div>`,
      )
      .join("");
    return bar;
  };
  const start = async (...rendered: Parameters<typeof page>) => {
    document.body.replaceChildren(page(...rendered));
    application = Application.start();
    application.register(identifier, controller);
    await tick();
  };
  const morph = async (...rendered: Parameters<typeof page>) => {
    morphElement(byId("bar"), page(...rendered));
    await tick();
  };
  const trigger = (key: string) => query(`[aria-controls="${key}"]`);
  const open = () => ["one", "two", "three"].filter((key) => !byId(key).hidden);
  const expanded = () =>
    ["one", "two", "three"].filter((key) => trigger(key).getAttribute("aria-expanded") === "true");

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("keeps the open one by the id its trigger names, where no trigger has one", async () => {
    await start("", false);
    trigger("two").click();

    for (const _ of [1, 2]) await morph("", false);

    expect([open(), expanded()]).toEqual([["two"], ["two"]]);
    expect(pressEscape()).toBe(true);
    expect([open(), expanded()]).toEqual([[], []]);
  });

  it("gives way to the one the server opens, with the focus inside", async () => {
    await start();
    trigger("one").click();
    query("button", byId("one")).focus();

    await morph("three");

    expect([open(), expanded()]).toEqual([["three"], ["three"]]);
    expect(document.activeElement).toBe(trigger("one"));
    expect(pressEscape()).toBe(true);
    expect([open(), expanded()]).toEqual([[], []]);
    expect(pressEscape()).toBe(false);
  });

  it("starts a pair closed that a morph adds", async () => {
    await start();
    trigger("one").click();
    const rendered = page();
    const added = page("two").querySelectorAll("#to-two, #two");
    for (const [index, element] of [...added].entries()) {
      element.id = index === 0 ? "to-four" : "four";
      element.setAttribute("aria-expanded", "false");
      element.setAttribute("aria-controls", "four");
    }
    rendered.append(...added);

    morphElement(byId("bar"), rendered);
    await tick();

    expect(byId("four").hidden).toBe(true);
    expect([open(), expanded()]).toEqual([["one"], ["one"]]);
  });

  it("brings a pair in line whose surface leaves and comes back alone", async () => {
    await start();
    trigger("one").click();

    byId("one").remove();
    await tick();
    expect(expanded()).toEqual([]);
    expect(pressEscape()).toBe(false);

    trigger("one").after(query("#one", page("one")));
    await tick();
    expect([open(), expanded()]).toEqual([[], []]);
  });

  it("brings a pair in line whose trigger leaves and comes back alone", async () => {
    await start();
    trigger("one").click();

    trigger("one").remove();
    await tick();
    // Escape is the page's again: nothing is left that says what is open.
    expect(pressEscape()).toBe(false);

    byId("one").before(query("#to-one", page()));
    await tick();
    const isOpen = open().length > 0;
    expect(expanded()).toEqual(open());
    expect(pressEscape()).toBe(isOpen);
  });

  it("gives a surface that stops being one its own hidden back", async () => {
    await start("one");
    expect(open()).toEqual([]);

    byId("one").removeAttribute(`data-${identifier}-target`);
    trigger("one").removeAttribute(`data-${identifier}-target`);
    await tick();

    expect([open(), expanded()]).toEqual([["one"], ["one"]]);
  });
});

describe("the tab stop of a menubar across morphs", () => {
  let application: Application;
  const bar = (stop = "", identified = true) => {
    const element = document.createElement("div");
    element.id = "bar";
    element.setAttribute("data-controller", "stimeo--menubar");
    element.innerHTML = ["one", "two", "three"]
      .map(
        (key) => `
          <button ${identified ? `id="${key}"` : ""} class="${key}" type="button" role="menuitem"
                  ${stop ? `tabindex="${stop === key ? 0 : -1}"` : ""}
                  data-stimeo--menubar-target="top"
                  data-action="keydown->stimeo--menubar#onTopKeydown">${key}</button>`,
      )
      .join("");
    return element;
  };
  const start = async (...rendered: Parameters<typeof bar>) => {
    document.body.replaceChildren(bar(...rendered));
    application = Application.start();
    application.register("stimeo--menubar", MenubarController);
    await tick();
    query(".one").focus();
    press(query(".one"), "ArrowRight");
    expect(stops()).toEqual(["two"]);
  };
  const stops = () =>
    [...byId("bar").querySelectorAll<HTMLElement>("button")]
      .filter((top) => top.tabIndex === 0)
      .map((top) => top.className);

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it.each<[string, Parameters<typeof bar>, Parameters<typeof bar>, string, string]>([
    ["stays while the server renders the same one", ["one"], ["one"], "two", "two"],
    ["stays while the server renders none", [], [], "two", "two"],
    ["goes where the server moves it unless focus is there", ["one"], ["three"], "two", "three"],
    ["starts over where nothing tells the items", ["one", false], ["one", false], "one", "one"],
  ])("%s", async (_, before, after, focused, expected) => {
    for (const isFocused of [true, false]) {
      await start(...before);
      if (!isFocused) query(".two").blur();

      for (const __ of [1, 2]) {
        morphElement(byId("bar"), bar(...after));
        await tick();
      }

      expect(stops(), String(isFocused)).toEqual([isFocused ? focused : expected]);
      disconnectAndStopApplication(application);
    }
  });

  it("stays where the server puts its own on a top it adds in front", async () => {
    await start("one");
    query(".two").blur();
    const rendered = bar("one");
    const added = query(".one", rendered).cloneNode(true) as HTMLElement;
    added.id = added.className = "zero";
    query(".one", rendered).tabIndex = -1;
    rendered.prepend(added);

    morphElement(byId("bar"), rendered);
    await tick();

    expect(byId("zero").parentElement).toBe(byId("bar"));
    expect(stops()).toEqual(["two"]);
  });
});
