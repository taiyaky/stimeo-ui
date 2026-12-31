import { Application, Controller } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerStimeo } from "../src/index";
import { EscapeLayer } from "../src/utils/escape_layer";
import { controllersMatching } from "./helpers/controller_sources";
import { type Leftovers, NOTHING, recordLeftovers } from "./helpers/cut_in_connect";
import { byId } from "./helpers/dom";
import { KINDS } from "./helpers/escape_kinds";
import { keyEvent, typeKey } from "./helpers/keyboard";
import { at } from "./helpers/modal_places";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/*
 * A page can keep a reference to a controller and call it after it was turned off. Nothing
 * would end what it starts then: Escape would go on being answered, a trap would keep the page
 * `inert` and locked, and a listener would outlive the component. `ASKED` holds every way to
 * ask for such a state, `NO_ROW` the components that take listeners of the page in a set of
 * their own yet start none when asked; a component on neither list fails the first test.
 */

/** What acts on the whole page: a place in the Escape stack, a trap, listeners for one state. */
const ACTS_ON_THE_PAGE = [
  /\bEscapeLayer\b/,
  /\bFocusTrap\b/,
  /#(?!listeners\b)\w*[lL]isteners\.add\(\s*(?:document|window)\b/,
];

const NO_ROW: Record<string, string> = {
  "dirty-form": "guards the page from an edit alone, which it hears through its own listeners",
  "frame-loading": "listens for the length of a load, which its frame alone starts",
  idle: "listens for as long as it is connected, whatever it is asked",
  presence: "listens from the subscription a connection makes",
};

/** One call: the action, and the event it gets, on the trigger or on what is inside. */
type Step = readonly [action: string, event: string, on?: "inside" | "trigger"];

interface Row {
  /** The markup, with `in-trigger`, `in-overlay` and `in-inside` where the component has them. */
  readonly markup: string;
  /** Every way to ask for the open state. */
  readonly opens: readonly Step[];
  /** What ends it. */
  readonly close: string;
  /** Whether it shows its content even so, and holds nothing for it. */
  readonly shows: boolean;
  /** Whether the state is on, where it is not the overlay being on screen. */
  readonly isOpen?: () => boolean;
}

const kind = (name: string): string =>
  (KINDS.find((candidate) => candidate.kind === name) as (typeof KINDS)[number]).markup("in", "");

/** A surface of a modal with one control inside. */
const surface = (name: string, target: string, attributes = ""): string => `
  <div data-controller="stimeo--${name}">
    <button type="button" id="in-trigger" ${attributes}>Open</button>
    <div id="in-overlay" role="dialog" aria-modal="true" aria-label="Surface"
         ${at(name, target)} hidden>
      <input id="in-inside" aria-label="Field"
             ${name === "command-palette" ? at(name, "input") : ""}>
      <button type="button" ${name === "alert-dialog" ? at(name, "cancel") : ""}>Close</button>
    </div>
  </div>`;

const CLICK: Step = ["open", "click"];
const TOGGLE: Step = ["toggle", "click"];

const ASKED: Record<string, Row> = {
  "alert-dialog": {
    markup: surface("alert-dialog", "dialog"),
    opens: [CLICK],
    close: "cancel",
    shows: false,
  },
  "command-palette": {
    markup: surface("command-palette", "dialog"),
    opens: [CLICK, TOGGLE],
    close: "close",
    shows: false,
  },
  confirm: {
    markup: surface("confirm", "dialog"),
    opens: [["request", "click"]],
    close: "cancel",
    shows: false,
  },
  "context-menu": {
    markup: kind("context-menu"),
    opens: [
      ["open", "contextmenu"],
      ["onRegionKeydown", "ContextMenu"],
    ],
    close: "activate",
    shows: true,
  },
  dialog: { markup: kind("dialog"), opens: [CLICK], close: "close", shows: false },
  drawer: { markup: surface("drawer", "panel"), opens: [CLICK], close: "close", shows: false },
  dropdown: { markup: kind("dropdown"), opens: [CLICK, TOGGLE], close: "close", shows: true },
  editable: {
    markup: `
      <div data-controller="stimeo--editable">
        <button type="button" id="in-trigger" ${at("editable", "display")}>Name</button>
        <input id="in-overlay" aria-label="Name" ${at("editable", "input")} hidden>
      </div>`,
    opens: [
      ["edit", "click"],
      ["onDisplayKeydown", "F2"],
    ],
    close: "cancel",
    shows: false,
  },
  focus: {
    markup: `
      <div id="in-overlay" data-controller="stimeo--focus">
        <button type="button" id="in-inside">Inside</button>
      </div>`,
    opens: [["activate", "click"]],
    close: "deactivate",
    shows: false,
    isOpen: () => byId("in-overlay").hasAttribute("data-focus-trapped"),
  },
  "hover-card": { markup: kind("hover-card"), opens: [CLICK], close: "close", shows: true },
  menu: {
    markup: kind("menu"),
    opens: [CLICK, TOGGLE, ["onTriggerKeydown", "ArrowDown"], ["onTriggerKeydown", "ArrowUp"]],
    close: "close",
    shows: true,
  },
  menubar: {
    markup: kind("menubar"),
    opens: [TOGGLE, ["onTopKeydown", "ArrowDown"], ["onTopKeydown", "ArrowUp"]],
    close: "toggle",
    shows: true,
  },
  "navigation-menu": {
    markup: kind("navigation-menu"),
    opens: [TOGGLE],
    close: "toggle",
    shows: true,
  },
  popover: { markup: kind("popover"), opens: [CLICK, TOGGLE], close: "close", shows: true },
  sidebar: {
    markup: surface("sidebar", "panel", at("sidebar", "trigger")),
    opens: [CLICK, TOGGLE],
    close: "close",
    shows: false,
  },
  tooltip: { markup: kind("tooltip"), opens: [["show", "click"]], close: "hide", shows: true },
};

/** Every row under each way it is asked. */
const WAYS = Object.entries(ASKED).flatMap(([name, row]) =>
  row.opens.map((step) => [name, step[0], step[1], row] as const),
);

describe("a component asked to open after it was turned off", () => {
  let application: Application | undefined;

  beforeEach(() => {
    // A narrow page, where the sidebar opens over the content.
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    if (application) disconnectAndStopApplication(application);
    application = undefined;
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    document.body.removeAttribute("style");
  });

  /** The component of `name`, asked by {@link ask} alone, and a control that has focus. */
  const mount = async (name: string): Promise<{ root: HTMLElement; controller: Controller }> => {
    const markup = (ASKED[name] as Row).markup.replace(/data-action="[^"]*"/g, "");
    document.body.innerHTML = `${markup}<button type="button" id="outside">Outside</button>`;
    application = Application.start();
    registerStimeo(application);
    await tick();
    const root = document.querySelector<HTMLElement>("[data-controller]") as HTMLElement;
    const controller = application.getControllerForElementAndIdentifier(root, `stimeo--${name}`);
    if (!controller) throw new Error(`No ${name}`);
    byId("outside").focus();
    return { root, controller };
  };

  /** Calls the action with a real event, as a page that keeps the controller can. */
  const ask = (controller: Controller, [action, event, on = "trigger"]: Step): void => {
    const element = document.getElementById(`in-${on}`) ?? byId("in-inside");
    const type = event === "click" || event === "contextmenu" ? event : "keydown";
    const call = Reflect.get(controller, action) as (event: Event) => void;
    element.addEventListener(type, (asked) => call.call(controller, asked), { once: true });
    if (type === "keydown") typeKey(element, event);
    else element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
  };

  const isOpen = ({ isOpen: read }: Row): boolean => (read ? read() : !byId("in-overlay").hidden);

  /** What the page still has of it, besides what it holds. */
  const page = () => ({
    inert: document.querySelectorAll("[inert]").length,
    overflow: document.body.style.overflow,
    focus: document.activeElement?.id,
    escape: typeKey(document, keyEvent("Escape", { bubbles: true })).defaultPrevented,
  });
  const UNTOUCHED = { inert: 0, overflow: "", focus: "outside", escape: false };

  it("has a row, or a reason without one, for every component that acts on the whole page", () => {
    expect([...Object.keys(ASKED), ...Object.keys(NO_ROW)].sort()).toEqual(
      controllersMatching(ACTS_ON_THE_PAGE),
    );
  });

  it.each(WAYS)("holds nothing of the page: %s, %s by %s", async (name, action, event, row) => {
    const { root, controller } = await mount(name);
    application?.unload(`stimeo--${name}`);

    const finish = recordLeftovers(`stimeo--${name}`, root, () => true);
    ask(controller, [action, event]);

    expect(await finish()).toEqual(NOTHING);
    expect(page()).toEqual(UNTOUCHED);
    expect(isOpen(row)).toBe(row.shows);
  });

  it.each(WAYS)(
    "holds something while it is on: %s, %s by %s",
    async (name, action, event, row) => {
      const { root, controller } = await mount(name);

      const finish = recordLeftovers(`stimeo--${name}`, root, () => false);
      ask(controller, [action, event]);

      const { listeners, layers } = await finish();
      expect([...listeners, ...layers]).not.toEqual([]);
      expect(isOpen(row)).toBe(true);
    },
  );

  it.each(Object.entries(ASKED))(
    "opens and closes again once it is turned back on: %s",
    async (name, row) => {
      const { root, controller } = await mount(name);
      const [open] = row.opens as [Step];
      root.removeAttribute("data-controller");
      await tick();
      ask(controller, open);

      root.setAttribute("data-controller", `stimeo--${name}`);
      await tick();
      expect(isOpen(row)).toBe(false);
      const finish = recordLeftovers(`stimeo--${name}`, root, () => false);
      ask(controller, open);
      expect(isOpen(row)).toBe(true);
      ask(controller, [row.close, "click"]);
      const { listeners, layers } = await finish();

      expect([...listeners, ...layers]).toEqual([]);
      expect(isOpen(row)).toBe(false);
      expect(page()).toMatchObject({ inert: 0, overflow: "", escape: false });
    },
  );

  /** The keys that end or go on with what is shown a moment later. */
  const LATER: readonly [name: string, open: Step, press: Step][] = [
    ["context-menu", ["open", "contextmenu"], ["onItemKeydown", "Tab", "inside"]],
    ["menu", CLICK, ["onItemKeydown", "Tab", "inside"]],
    ["menubar", TOGGLE, ["onItemKeydown", "Tab", "inside"]],
    ["menubar", TOGGLE, ["onTopKeydown", "Tab"]],
    ["menubar", TOGGLE, ["onItemKeydown", "n", "inside"]],
  ];

  it.each(
    LATER.flatMap((row) => [
      [...row, "starts a timer while it is on", 1] as const,
      [...row, "starts none after it was turned off", 0] as const,
    ]),
  )("%s, %s: %s in what it shows %s", async (name, open, press, _, timers) => {
    const { root, controller } = await mount(name);
    if (timers === 0) application?.unload(`stimeo--${name}`);
    const finish = recordLeftovers(`stimeo--${name}`, root, () => false);
    ask(controller, open);
    ask(controller, press);

    const started = vi.getTimerCount();
    await finish();

    expect(started).toBe(timers);
  });
});

describe("the record of what a controller leaves", () => {
  const layer = new EscapeLayer();
  const observer = new MutationObserver(() => {});
  let application: Application | undefined;

  afterEach(async () => {
    layer.deactivate();
    observer.disconnect();
    if (application) await disconnectAndStopApplication(application);
    application = undefined;
    document.body.innerHTML = "";
  });

  /** One thing left behind each, and what the record says of it. An open layer hears its key. */
  const LEFT: readonly [
    what: keyof Leftovers,
    leave: (own: Controller) => void,
    said: Partial<Leftovers>,
  ][] = [
    [
      "listeners",
      ({ element }) => element.addEventListener("click", () => {}),
      { listeners: ["root:click"] },
    ],
    [
      "observers",
      ({ element }) => observer.observe(element, { attributes: true }),
      { observers: 1 },
    ],
    ["timers", () => setTimeout(() => {}, 1), { timers: 1 }],
    ["loans", ({ element }) => element.setAttribute("data-leaving-loan", ""), { loans: ["root"] }],
    [
      "layers",
      ({ element }) => layer.activate(document, { onDismiss: () => {}, regions: () => [element] }),
      { layers: ["root"], listeners: ["HTMLDocument:keydown"] },
    ],
    ["events", (own) => own.dispatch("left"), { events: ["left"] }],
  ];

  it.each(LEFT)("names the %s", async (_, leave, said) => {
    document.body.innerHTML = '<div id="root" data-controller="leaving"></div>';
    application = Application.start();
    application.register("leaving", class extends Controller {});
    await tick();
    const root = byId("root");
    const own = application.getControllerForElementAndIdentifier(root, "leaving") as Controller;
    const finish = recordLeftovers("leaving", root, () => true);

    leave(own);

    expect(await finish()).toEqual({ ...NOTHING, ...said });
  });
});
