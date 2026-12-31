import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setCableConsumer } from "../../src/cable/consumer";
import { LiveCounterController } from "../../src/cable/live_counter_controller";
import { PresenceController } from "../../src/cable/presence_controller";
import { TypingIndicatorController } from "../../src/cable/typing_indicator_controller";
import { AnnouncerController } from "../../src/controllers/announcer_controller";
import { AspectRatioController } from "../../src/controllers/aspect_ratio_controller";
import { AutoSubmitController } from "../../src/controllers/auto_submit_controller";
import { AvatarController } from "../../src/controllers/avatar_controller";
import { CarouselController } from "../../src/controllers/carousel_controller";
import { ClipboardController } from "../../src/controllers/clipboard_controller";
import { CountUpController } from "../../src/controllers/count_up_controller";
import { DialogController } from "../../src/controllers/dialog_controller";
import { DirtyFormController } from "../../src/controllers/dirty_form_controller";
import { EmptyStateController } from "../../src/controllers/empty_state_controller";
import { FlashController } from "../../src/controllers/flash_controller";
import { FocusController } from "../../src/controllers/focus_controller";
import { FrameLoadingController } from "../../src/controllers/frame_loading_controller";
import { HighlightController } from "../../src/controllers/highlight_controller";
import { IntersectionController } from "../../src/controllers/intersection_controller";
import { LazyFrameController } from "../../src/controllers/lazy_frame_controller";
import { MasonryController } from "../../src/controllers/masonry_controller";
import { MeterController } from "../../src/controllers/meter_controller";
import { NetworkStatusController } from "../../src/controllers/network_status_controller";
import { OptimisticController } from "../../src/controllers/optimistic_controller";
import { OverflowIndicatorController } from "../../src/controllers/overflow_indicator_controller";
import { PersistController } from "../../src/controllers/persist_controller";
import { PointerDragController } from "../../src/controllers/pointer_drag_controller";
import { PortalController } from "../../src/controllers/portal_controller";
import { ProgressController } from "../../src/controllers/progress_controller";
import { ResizableController } from "../../src/controllers/resizable_controller";
import { RovingController } from "../../src/controllers/roving_controller";
import { ScrollVisibilityController } from "../../src/controllers/scroll_visibility_controller";
import { ScrollspyController } from "../../src/controllers/scrollspy_controller";
import { SkeletonController } from "../../src/controllers/skeleton_controller";
import { SortableController } from "../../src/controllers/sortable_controller";
import { StickToBottomController } from "../../src/controllers/stick_to_bottom_controller";
import { StickyObserverController } from "../../src/controllers/sticky_observer_controller";
import { SubmitOnceController } from "../../src/controllers/submit_once_controller";
import { ThemeController } from "../../src/controllers/theme_controller";
import { ToastController } from "../../src/controllers/toast_controller";
import { ToolbarController } from "../../src/controllers/toolbar_controller";
import { listens, says } from "../helpers/cable";
import { rememberedAt } from "../helpers/dismissed_items";
import { byId, query } from "../helpers/dom";
import { typeKey } from "../helpers/keyboard";
import { changedAttributes } from "../helpers/mutations";
import { reportLeaving, reportRemovals } from "../helpers/removal_reports";
import { defineStateAcrossMorphs } from "../helpers/state_across_morphs";
import {
  countConnections,
  disconnectAndStopApplication,
  restoreFromCache,
} from "../helpers/stimulus";
import { delay, tick } from "../helpers/timing";
import { morphContent, morphElement } from "../helpers/turbo_morph";

/** The attributes `names` of the element with `id`. */
const read = (id: string, ...names: string[]) => names.map((name) => byId(id).getAttribute(name));

/** Sends the component's element one of the events its actions listen for. */
const send = (type: string, detail?: unknown) =>
  void byId("host").dispatchEvent(new CustomEvent(type, { detail }));

/** What every live observer reports to; happy-dom has no layout to observe. */
const observers = new Set<(entries: object[]) => void>();
const reportEntry = (entry: object) => {
  for (const callback of [...observers]) callback([entry]);
};
vi.stubGlobal(
  "IntersectionObserver",
  class {
    readonly #callback: (entries: object[]) => void;
    constructor(callback: (entries: object[]) => void) {
      this.#callback = callback;
    }
    observe() {
      observers.add(this.#callback);
    }
    unobserve() {}
    disconnect() {
      observers.delete(this.#callback);
    }
  },
);
/** Where the browser finds the observed element: on screen, above its top edge, or below. */
const place = (where: "on screen" | "above" | "below") => {
  const top = { "on screen": 300, above: -150, below: 800 }[where];
  reportEntry({
    isIntersecting: where === "on screen",
    intersectionRatio: where === "on screen" ? 0.5 : 0,
    boundingClientRect: { top, bottom: top + 100, width: 200, height: 100 },
    rootBounds: { top: 0, bottom: 600, width: 200, height: 600 },
  });
};
const property = (id: string, name: string) => byId(id).style.getPropertyValue(name);

/** For a component that shows its state before anyone acts on it. */
const nothing = () => {};

const skeleton = (
  state = 'aria-busy="true"',
  { bones = "", content = "hidden", wait = 0 } = {},
) => `
  <div id="host" HOST ${state} data-stimeo--skeleton-min-duration-value="${wait}"
       data-action="ready->stimeo--skeleton#ready reset->stimeo--skeleton#reset">
    <div id="bones" aria-hidden="true" ${bones} data-stimeo--skeleton-target="placeholder"></div>
    <div id="content" ${content} data-stimeo--skeleton-target="content">Results</div>
  </div>`;

const skeletons = {
  identifier: "stimeo--skeleton",
  controller: SkeletonController,
  shows: () => [
    ...read("host", "data-state", "aria-busy"),
    ...["bones", "content"].flatMap((id) => read(id, "hidden")),
  ],
};

const network = ({ offline = "hidden", online = "hidden", state = "", autoHide = 0 } = {}) => `
  <div id="host" HOST ${state} data-stimeo--network-status-online-auto-hide-value="${autoHide}">
    <div id="offline" ${offline} data-stimeo--network-status-target="offline">Offline</div>
    <div id="online" ${online} data-stimeo--network-status-target="online">Back online</div>
  </div>`;

/** The browser loses the connection, or finds it again. */
const connection = (online: boolean) => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  window.dispatchEvent(new Event(online ? "online" : "offline"));
};

// The browser decides the state, whatever the server renders.
const networks = {
  identifier: "stimeo--network-status",
  controller: NetworkStatusController,
  page: network(),
  changed: network({ offline: 'hidden="until-found"', online: "", state: 'data-state="offline"' }),
  derived: network({ offline: "", online: "" }),
  shows: () => [
    ...read("host", "data-state"),
    ...["offline", "online"].flatMap((id) => read(id, "hidden")),
  ],
};

const sticky = (stuck = "") => `
  <div id="host" HOST>
    <div id="sentinel" aria-hidden="true" data-stimeo--sticky-observer-target="sentinel"></div>
    <header id="bar" ${stuck} data-stimeo--sticky-observer-target="element">Bar</header>
  </div>`;

const masonry = (column = "", style = "") => `
  <div id="host" HOST ${style}>
    <article id="one" ${column} data-stimeo--masonry-target="item">One</article>
    <article id="two" ${column} data-stimeo--masonry-target="item">Two</article>
  </div>`;

const optimistic = ({ own = "", off = "", on = "hidden", ids = true } = {}) => `
  <div id="host" HOST ${own}>
    <i ${ids ? 'id="off"' : ""} ${off} data-stimeo--optimistic-target="hide">Like</i>
    <b ${ids ? 'id="on"' : ""} ${on} data-stimeo--optimistic-target="show">Liked</b>
  </div>`;

const submission = (phase: "start" | "end", success?: boolean) =>
  send(`turbo:submit-${phase}`, { success });

const optimistics = {
  identifier: "stimeo--optimistic",
  controller: OptimisticController,
  act: () => submission("start"),
  shows: () => [
    ...read("host", "data-optimistic", "aria-busy"),
    ...["i", "b"].map((face) => query(face).getAttribute("hidden")),
  ],
  acted: ["true", "true", "", null],
};

const scope = (own = "", id = 'id="host"') => `
  <button id="opener">Open</button>
  <div ${id} HOST ${own}
       data-action="open->stimeo--focus#activate close->stimeo--focus#deactivate">
    <button id="field">Field</button><button id="last">Last</button>
  </div>`;

const scopes = {
  identifier: "stimeo--focus",
  controller: FocusController,
  shows: () => [
    ...read("host", "data-stimeo--focus-trap-value", "data-focus-trapped"),
    document.activeElement?.id,
  ],
};
/** Whether `Tab` from the last control of the scope goes round to its first one. */
const cycles = () => {
  byId("last").focus();
  typeKey(byId("last"), "Tab");
  return document.activeElement === byId("field");
};

const splitter = (value = "50", { own = "", bar = "", id = 'id="host"' } = {}) => `
  <div ${id} HOST ${own} data-stimeo--resizable-value-value="${value}"
       data-stimeo--resizable-min-value="20">
    <div id="start" data-stimeo--resizable-target="primary">One</div>
    <div id="bar" role="separator" tabindex="0" aria-orientation="vertical" ${bar}
         data-stimeo--resizable-target="separator"
         data-action="pointerdown->stimeo--resizable#onPointerDown
                      keydown->stimeo--resizable#onKeydown"></div>
    <div data-stimeo--resizable-target="secondary">Two</div>
  </div>`;

const splitters = {
  identifier: "stimeo--resizable",
  controller: ResizableController,
  shows: () => [
    ...read("host", "data-stimeo--resizable-value-value", "data-dragging"),
    property("host", "--stimeo--resizable-fraction"),
    ...read("bar", "aria-valuenow", "aria-valuemin", "aria-valuemax"),
  ],
};
/** Sends the separator what a pointer over a splitter 100 pixels wide does at `clientX`. */
const point = (type: "down" | "move" | "up", clientX: number) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, 100),
  );
  byId("bar").dispatchEvent(
    new PointerEvent(`pointer${type}`, { bubbles: true, button: 0, pointerId: 1, clientX }),
  );
};

const gauge = (kind: "progress" | "meter", value: number, own = "", id = 'id="host"') => `
  <div ${id} HOST ${own} aria-valuenow="${value}" data-stimeo--${kind}-value-value="${value}"
       data-action="set->stimeo--${kind}#setValue"></div>`;

const gauges = (kind: "progress" | "meter") => ({
  shows: () => [
    ...read("host", `data-stimeo--${kind}-value-value`, "aria-valuenow", "aria-valuemax"),
    ...read("host", "data-state"),
    property("host", `--stimeo--${kind}-ratio`),
  ],
});
/** What the server renders of a range whose end it does not say right. */
const WRONG = 'aria-valuemax="50" style="color: red"';

/** A carousel whose server declares the slide `selected`, told apart by ids unless `plain`. */
const slideshow = ({ selected = 1, autoplay = "", plain = false, own = "", active = 0 } = {}) => {
  const target = (name: string) => `data-stimeo--carousel-target="${name}"`;
  const id = (name: string) => (plain ? "" : `id="${name}"`);
  return `
  <section id="host" HOST aria-label="Photos" ${autoplay}>
    <button id="toggle" ${target("playToggle")}>Autoplay</button>
    <div id="view" ${target("viewport")} ${own}>${[1, 2, 3]
      .map(
        (slide) => `<div ${id(`s${slide}`)} ${slide === active ? 'data-state="active"' : ""}
          ${target("slide")}>${slide}</div>`,
      )
      .join("")}</div>
    <button id="on" ${target("next")}>Next</button>
    <div role="tablist">${[1, 2, 3]
      .map(
        (slide) => `<button ${id(`p${slide}`)} role="tab" aria-selected="${slide === selected}"
          ${target("picker")}>${slide}</button>`,
      )
      .join("")}</div>
  </section>`;
};
const rotation = (value: string) => `data-stimeo--carousel-autoplay-value="${value}"`;
const showsSlides = () =>
  [1, 2, 3].map((slide) =>
    [
      ...read(`s${slide}`, "data-state", "hidden", "inert"),
      ...read(`p${slide}`, "aria-selected", "tabindex"),
    ].join(),
  );
const [CURRENT, AWAY] = ["active,,,true,0", "inactive,,,false,-1"];

defineStateAcrossMorphs([
  {
    name: "carousel the user moved on",
    identifier: "stimeo--carousel",
    controller: CarouselController,
    page: slideshow(),
    changed: slideshow({ selected: 3 }),
    derived: slideshow({ own: 'aria-live="assertive"' }),
    act: () => byId("on").click(),
    shows: () => [...showsSlides(), ...read("view", "aria-live")],
    acted: [AWAY, CURRENT, AWAY, "polite"],
    followed: [AWAY, AWAY, CURRENT, "polite"],
    reports: ["reconcile"],
    goesOn: () => {
      byId("on").click();
      expect(showsSlides()).toEqual([AWAY, AWAY, CURRENT]);
    },
  },
  {
    name: "carousel the user stopped",
    identifier: "stimeo--carousel",
    controller: CarouselController,
    page: slideshow({ autoplay: rotation("true") }),
    changed: slideshow(),
    act: () => byId("toggle").click(),
    shows: () => [
      ...read("host", "data-stimeo--carousel-autoplay-value", "data-state"),
      ...read("toggle", "aria-pressed"),
    ],
    acted: ["false", "paused", "false"],
    followed: [null, "paused", "false"],
    goesOn: () => {
      byId("toggle").click();
      expect(read("host", "data-state")).toEqual(["playing"]);
    },
  },
]);

/** Three buttons of one Tab stop, which the server puts on the one at `stop`. */
const buttons = (identifier: string, target: string, stop = 0, plain = false) => `
  <div id="host" HOST>${[1, 2, 3]
    .map(
      (place) => `<button ${plain ? "" : `id="b${place}"`} data-${identifier}-target="${target}"
        ${stop ? `tabindex="${place === stop ? 0 : -1}"` : ""}>${place}</button>`,
    )
    .join("")}</div>`;
const buttonRows = [
  ["stimeo--roving", RovingController, "item"],
  ["stimeo--toolbar", ToolbarController, "control"],
] as const;

defineStateAcrossMorphs(
  buttonRows.map(([identifier, controller, target]) => ({
    name: `Tab stop of ${identifier}`,
    identifier,
    controller,
    page: buttons(identifier, target),
    changed: buttons(identifier, target, 3),
    act: () => {
      byId("b1").focus();
      typeKey(byId("b1"), "ArrowRight");
      byId("b2").blur();
    },
    shows: () => ["b1", "b2", "b3"].flatMap((id) => read(id, "tabindex")),
    acted: ["-1", "0", "-1"],
    followed: ["-1", "-1", "0"],
    goesOn: () => {
      byId("b2").focus();
      typeKey(byId("b2"), "ArrowRight");
      expect(document.activeElement).toBe(byId("b3"));
    },
  })),
);

const counted = (number = "1,200", own = "", duration = 1) => `
  <p id="host" HOST ${own} data-stimeo--count-up-duration-value="${duration}"
     data-action="start->stimeo--count-up#start">${number}<small> users</small></p>`;

defineStateAcrossMorphs([
  {
    name: "count that has finished",
    identifier: "stimeo--count-up",
    controller: CountUpController,
    page: counted(),
    changed: counted("1,500"),
    act: async () => {
      send("start");
      await delay(60);
    },
    shows: () => [byId("host").textContent?.trim(), ...read("host", "data-count-up-done")],
    acted: ["1,200 users", "true"],
    followed: ["1,500 users", "true"],
    goesOn: () => {
      send("start");
      expect(byId("host").querySelector("[role=img]")).toBeNull();
    },
  },
]);

const avatar = (src = "/gone.png", hidden = "hidden", own = "") => `
  <span id="host" HOST role="img" aria-label="Jane Doe" ${own}
        data-stimeo--avatar-src-value="${src}">
    <img id="image" alt="" aria-hidden="true" data-stimeo--avatar-target="image"
         data-action="error->stimeo--avatar#onError">
    <span id="initials" aria-hidden="true" ${hidden} data-stimeo--avatar-target="fallback">JD</span>
  </span>`;

/** The browser has given the first image up, and has not begun with another one. */
const failsToLoad = () => {
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockImplementation(function (
    this: HTMLImageElement,
  ) {
    return this.getAttribute("src") === "/gone.png";
  });
};

defineStateAcrossMorphs([
  {
    name: "avatar whose image failed",
    identifier: "stimeo--avatar",
    controller: AvatarController,
    page: avatar(),
    changed: avatar("/new.png"),
    derived: avatar("/gone.png", "", 'data-state="loading"'),
    browser: failsToLoad,
    act: () => {
      failsToLoad();
      byId("image").dispatchEvent(new Event("error"));
    },
    shows: () => [
      ...read("host", "data-state"),
      ...read("image", "src", "hidden"),
      ...read("initials", "hidden"),
    ],
    acted: ["error", "/gone.png", "", null],
    followed: ["loading", "/new.png", null, ""],
  },
]);

const bar = (mode = "direction", own = "") => `
  <div id="host" HOST ${own} data-stimeo--scroll-visibility-mode-value="${mode}"
       data-stimeo--scroll-visibility-offset-value="100">
    <button id="bar" data-stimeo--scroll-visibility-target="element">Top</button>
  </div>`;
const scrollPage = async (top: number) => {
  vi.spyOn(window, "scrollY", "get").mockReturnValue(top);
  window.dispatchEvent(new Event("scroll"));
  await delay(20);
};

const messages = ({ threshold = 10, jump = "hidden", own = "" } = {}) => `
  <div id="host" HOST ${own} data-stimeo--stick-to-bottom-pin-on-connect-value="true"
       data-stimeo--stick-to-bottom-threshold-value="${threshold}">
    <ul id="log" data-stimeo--stick-to-bottom-target="content"><li>One</li></ul>
    <button id="jump" ${jump} data-stimeo--stick-to-bottom-target="hasNew">New</button>
  </div>`;
/** Reads up in a log that has a box, while a message arrives below. */
const readUp = async () => {
  const log = byId("host");
  for (const [name, size] of Object.entries({ clientHeight: 100, scrollHeight: 500 })) {
    Object.defineProperty(log, name, { configurable: true, value: size });
  }
  log.scrollTop = 200;
  log.dispatchEvent(new Event("scroll"));
  const message = document.createElement("li");
  byId("log").append(message);
  await tick();
  message.remove();
};

defineStateAcrossMorphs([
  {
    name: "bar hidden on the way down",
    identifier: "stimeo--scroll-visibility",
    controller: ScrollVisibilityController,
    page: bar(),
    changed: bar("offset"),
    derived: bar("direction", 'data-state="visible"'),
    act: async () => {
      await scrollPage(200);
      await scrollPage(500);
    },
    shows: () => [...read("host", "data-state"), ...read("bar", "hidden")],
    acted: ["hidden", ""],
    followed: ["visible", null],
    reports: ["change"],
    goesOn: async () => {
      await scrollPage(300);
      expect(read("bar", "hidden")).toEqual([null]);
    },
  },
  {
    name: "log the reader left the end of",
    identifier: "stimeo--stick-to-bottom",
    controller: StickToBottomController,
    page: messages(),
    changed: messages({ threshold: 1000 }),
    derived: messages({ jump: "", own: 'data-pinned="true"' }),
    act: readUp,
    shows: () => [...read("host", "data-pinned", "data-has-new"), ...read("jump", "hidden")],
    acted: [null, "true", null],
    followed: ["true", null, ""],
    reports: ["pin"],
    goesOn: () => {
      byId("host").scrollTop = 400;
      byId("host").dispatchEvent(new Event("scroll"));
      expect(read("jump", "hidden")).toEqual([""]);
    },
  },
]);

const typing = (one = "{name} types", own = "", status = "") => `
  <div id="host" HOST ${own} data-stimeo--typing-indicator-channel-value="TypingChannel">
    <p id="status" data-stimeo--typing-indicator-target="status" data-one="${one}">${status}</p>
  </div>`;

const clipboard = (own = "", id = 'id="host"') => `
  <div ${id} HOST ${own} data-stimeo--clipboard-text-value="Link">
    <button id="copy" data-action="stimeo--clipboard#copy">Copy</button>
    <span id="slot" data-stimeo--clipboard-target="feedback"></span>
  </div>`;
/** Has the browser take what is copied, and copies. */
const copy = async () => {
  vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  byId("copy").click();
  await tick();
};

const card = (own = "", id = 'id="host"') => `
  <div ${id} HOST ${own} data-stimeo--pointer-drag-follow-value="true">
    <button id="grip" style="touch-action: none" type="button"
            data-stimeo--pointer-drag-target="handle">Move</button>
  </div>`;
const drag = (type: "down" | "move" | "up", clientX: number, clientY: number) =>
  void byId("grip").dispatchEvent(
    new PointerEvent(`pointer${type}`, { bubbles: true, pointerId: 1, clientX, clientY }),
  );
const cards = {
  identifier: "stimeo--pointer-drag",
  controller: PointerDragController,
  page: card(),
  changed: card('style="translate: 5px 5px"'),
  shows: () => [property("host", "translate"), ...read("host", "data-dragging")],
};

/** A list the server renders in `order`; `known` is what each row carries to be told apart. */
const sortable = (order = "abc", known = 'id="$"', hint = "", own = 'id="host"') => `
  <div ${own} HOST>
    <ul id="list" data-stimeo--sortable-target="list">
      ${[...order]
        .map(
          (name) => `<li ${known.replace("$", name)} data-stimeo--sortable-target="item">
            <button type="button">${name}</button></li>`,
        )
        .join("\n")}${hint}
    </ul>
  </div>`;
const row = (name: string) =>
  [...byId("list").querySelectorAll("li")].find((item) => item.textContent?.trim() === name);
/** The order of the rows by what they say. */
const sorted = () => [...byId("list").querySelectorAll("button")].map((item) => item.textContent);
/** What the drag of the row `name` reports; the rows move for `dy`, as for arrow presses. */
const carry = (type: "start" | "move" | "end" | "cancel", name: string, dy = 0) =>
  void row(name)?.dispatchEvent(
    new CustomEvent(`stimeo--pointer-drag:${type}`, {
      bubbles: true,
      detail: { pointerType: "keyboard", dx: 0, dy },
    }),
  );
const sortables = {
  identifier: "stimeo--sortable",
  controller: SortableController,
  page: sortable(),
  changed: sortable("cab"),
  // The order is the user's, and outlasts the component.
  left: sortable("bac"),
  shows: () => [sorted().join(""), ...read("host", "data-sortable-dragging")],
};

const strip = (own = "", next = "", known = true) => {
  const id = (name: string) => (known ? `id="${name}"` : "");
  const part = "data-stimeo--overflow-indicator";
  return `
  <div id="host" HOST>
    <button ${id("prev")} type="button" ${part}-direction-param="start">Back</button>
    <div ${id("viewport")} ${own} ${part}-target="viewport" tabindex="0"></div>
    <button ${id("on")} type="button" ${next} ${part}-direction-param="end">On</button>
  </div>`;
};
/** Lays out 500 pixels in a viewport of 100, scrolled to `left`. */
const scrolled = (left: number) => {
  for (const [name, size] of [
    ["scrollWidth", 500],
    ["clientWidth", 100],
    ["scrollLeft", left],
  ] as const) {
    vi.spyOn(HTMLElement.prototype, name, "get").mockReturnValue(size);
  }
  window.dispatchEvent(new Event("resize"));
};
const strips = {
  identifier: "stimeo--overflow-indicator",
  controller: OverflowIndicatorController,
  page: strip(),
  // Only the page the visitor scrolls knows the room that is left.
  changed: strip('data-overflow-start="false" data-overflow-end="true"', 'aria-disabled="false"'),
  shows: () => [
    ...read("viewport", "data-overflow-start", "data-overflow-end"),
    ...read("on", "disabled", "aria-disabled"),
    ...read("prev", "disabled"),
  ],
};

/** The page of a portal whose `content`, or else whose own element, belongs into `to`. */
const portal = (form: "content" | "element", to = "#there") => {
  const own = `HOST data-stimeo--portal-to-value="${to}"`;
  const box = (attributes: string, body: string) => `<div ${attributes}>${body}</div>`;
  const button = '<button id="ok" type="button">OK</button>';
  const node =
    form === "element"
      ? box(`id="host" ${own}`, button)
      : box(
          `id="host" ${own}`,
          `<i></i>${box('id="content" data-stimeo--portal-target="content"', button)}<b></b>`,
        );
  return `<div id="home">${node}</div><div id="there"></div><div id="elsewhere"></div>`;
};
/** Where the button is, by the ids around it. */
const portaled = () => [
  byId("ok").parentElement?.getAttribute("data-portaled"),
  byId("ok").parentElement?.parentElement?.id,
];
const portals = (["content", "element"] as const).map((form) => ({
  name: `portal of its ${form}`,
  identifier: "stimeo--portal",
  controller: PortalController,
  page: portal(form),
  changed: portal(form, "#elsewhere"),
  act: () => byId("ok").focus(),
  shows: portaled,
  acted: ["true", "there"],
  followed: ["true", "elsewhere"],
  reports: ["mount"],
  farewell: ["unmount"],
  // An element that is sent out itself stays there: it can have left its application's reach so.
  stopped: form === "element" ? [] : ["unmount"],
}));

const viewers = (other = "{count} here", own = "", count = "") => `
  <div id="host" HOST ${own} data-stimeo--presence-channel-value="PresenceChannel">
    <span id="count" data-stimeo--presence-target="count" data-other="${other}">${count}</span>
    <ul id="list" data-stimeo--presence-target="list"></ul>
    <template data-stimeo--presence-target="template">
      <li><button data-presence-name></button></li>
    </template>
  </div>`;
const present = () => [...byId("list").children].map((row) => row.textContent?.trim());

defineStateAcrossMorphs([
  {
    name: "someone typing",
    identifier: "stimeo--typing-indicator",
    controller: TypingIndicatorController,
    page: typing(),
    changed: typing("{name} writes"),
    derived: typing(undefined, 'data-typing="false"', "Nobody"),
    act: says({ name: "Alice" }),
    shows: () => [...read("host", "data-typing"), byId("status").textContent],
    acted: ["true", "Alice types"],
    followed: ["true", "Alice writes"],
    goesOn: () => {
      says({ name: "Bob" })();
      expect(byId("status").textContent).toBe("Alice and Bob are typing…");
    },
  },
  {
    name: "clipboard that has copied",
    identifier: "stimeo--clipboard",
    controller: ClipboardController,
    page: clipboard().replace(/<span.*span>/, ""),
    // The browser knows what was copied, whatever the server renders.
    changed: clipboard('data-state="idle"').replace(/<span.*span>/, ""),
    act: copy,
    shows: () => read("host", "data-state"),
    acted: ["copied"],
    followed: ["copied"],
  },
  ...portals,
  {
    ...cards,
    name: "card the visitor moved",
    act: () => {
      drag("down", 0, 0);
      drag("move", 20, 10);
      drag("up", 20, 10);
    },
    acted: ["20px 10px", null],
    followed: ["5px 5px", null],
    goesOn: () => {
      drag("down", 0, 0);
      drag("move", 5, 0);
      expect(property("host", "translate")).toBe("25px 10px");
      drag("up", 5, 0);
    },
  },
  {
    ...cards,
    name: "card that is being moved",
    act: () => {
      drag("down", 0, 0);
      drag("move", 20, 10);
    },
    acted: ["20px 10px", "true"],
    // The gesture answers for the place until it ends.
    followed: ["20px 10px", "true"],
    farewell: ["cancel"],
    goesOn: () => {
      drag("move", 25, 10);
      expect(property("host", "translate")).toBe("25px 10px");
      drag("up", 25, 10);
      expect(cards.shows()).toEqual(["25px 10px", null]);
    },
  },
  {
    ...strips,
    name: "strip scrolled to its end",
    browser: () => scrolled(400),
    act: () => scrolled(400),
    acted: ["true", "false", "", null, null],
    followed: ["true", "false", "", "false", null],
    goesOn: () => {
      scrolled(200);
      expect(strips.shows()).toEqual(["true", "true", null, null, null]);
    },
  },
  {
    ...strips,
    name: "strip whose last button has focus at the end",
    browser: () => scrolled(400),
    act: () => {
      scrolled(200);
      byId("on").focus();
      scrolled(400);
    },
    acted: ["true", "false", null, "true", null],
    followed: ["true", "false", null, "true", null],
  },
  {
    ...sortables,
    name: "list the visitor sorted",
    act: () => {
      row("a")?.querySelector("button")?.focus();
      carry("start", "a");
      carry("move", "a", 1);
      carry("end", "a");
    },
    acted: ["bac", null],
    followed: ["cab", null],
    goesOn: () => {
      carry("start", "a");
      carry("move", "a", 1);
      expect(sortables.shows()).toEqual(["bca", "true"]);
      carry("end", "a");
    },
  },
  {
    ...sortables,
    name: "list with a row on the move",
    act: () => {
      carry("cancel", "a");
      row("a")?.querySelector("button")?.focus();
      carry("start", "a");
      carry("move", "a", 1);
    },
    acted: ["bac", "true"],
    // The row goes on from the place the server gives it.
    followed: ["cab", "true"],
    goesOn: () => {
      carry("move", "a", 2);
      expect(sortables.shows()).toEqual(["bca", "true"]);
      carry("cancel", "a");
      expect(sortables.shows()).toEqual(["abc", null]);
    },
  },
  {
    name: "someone present",
    identifier: "stimeo--presence",
    controller: PresenceController,
    page: viewers(),
    changed: viewers("{count} viewing"),
    derived: viewers(undefined, 'data-present="false" data-present-count="0"', "0 here"),
    act: says({ id: "7", name: "Alice" }),
    shows: () => [
      ...read("host", "data-present", "data-present-count"),
      byId("count").textContent,
      present(),
    ],
    acted: ["true", "1", "1 here", ["Alice"]],
    followed: ["true", "1", "1 viewing", ["Alice"]],
    goesOn: () => {
      says({ id: "8", name: "Bob" })();
      expect(present()).toEqual(["Alice", "Bob"]);
      says({ id: "7", leaving: true })();
      expect(present()).toEqual(["Bob"]);
    },
  },
]);

const MODES = ["light", "dark", "system"];
const themes = (mode = "light", dark = "", id = 'id="host"') => `
  <div ${id} HOST role="radiogroup" aria-label="Theme" data-stimeo--theme-mode-value="${mode}">
    ${MODES.map(
      (value) => `<button id="${value}" role="radio" data-value="${value}"
        ${value === "dark" ? dark : ""} data-stimeo--theme-target="option"
        data-action="stimeo--theme#set">${value}</button>`,
    ).join("")}
  </div>`;
const themeButton = (mode = "light", own = "") => `
  <button id="host" HOST data-stimeo--theme-mode-value="${mode}" ${own}
          data-action="stimeo--theme#toggle">Dark</button>`;
/** Chooses a theme where the browser refuses to store it, so only the page knows it. */
const unsaved = (id: string) => () => {
  byId(id).click();
  localStorage.clear();
};
beforeEach(listens);
afterEach(() => {
  setCableConsumer(null);
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
});

defineStateAcrossMorphs([
  {
    name: "theme the visitor chose",
    identifier: "stimeo--theme",
    controller: ThemeController,
    page: themes(),
    changed: themes("system"),
    derived: themes("light", 'aria-checked="false" tabindex="-1"'),
    act: unsaved("dark"),
    shows: () => [
      ...read("host", "data-stimeo--theme-mode-value"),
      document.documentElement.dataset.theme,
      ...MODES.map((mode) => read(mode, "aria-checked", "tabindex").join(" ")),
    ],
    acted: ["dark", "dark", "false -1", "true 0", "false -1"],
    followed: ["system", "light", "false -1", "false -1", "true 0"],
    reports: ["reconcile"],
    goesOn: () => {
      byId("light").click();
      expect(read("light", "aria-checked")).toEqual(["true"]);
    },
  },
  {
    name: "theme button the visitor pressed",
    identifier: "stimeo--theme",
    controller: ThemeController,
    page: themeButton(),
    changed: themeButton("system"),
    derived: themeButton("light", 'aria-pressed="false"'),
    act: unsaved("host"),
    shows: () => [
      ...read("host", "data-stimeo--theme-mode-value", "aria-pressed"),
      document.documentElement.dataset.theme,
    ],
    acted: ["dark", "true", "dark"],
    followed: ["system", "false", "light"],
    reports: ["reconcile"],
    goesOn: () => {
      byId("host").click();
      expect(read("host", "aria-pressed")).toEqual(["false"]);
    },
  },
]);

defineStateAcrossMorphs([
  {
    ...gauges("progress"),
    name: "progress of a load on this page",
    identifier: "stimeo--progress",
    controller: ProgressController,
    page: gauge("progress", 40),
    changed: gauge("progress", 55),
    derived: gauge("progress", 40, WRONG),
    act: () => send("set", { value: 70 }),
    acted: ["70", "70", "100", "determinate", "0.7"],
    followed: ["55", "55", "100", "determinate", "0.55"],
    goesOn: () => {
      send("set", { value: 80 });
      expect(read("host", "aria-valuenow")).toEqual(["80"]);
    },
  },
  {
    ...gauges("progress"),
    name: "progress whose length turned out",
    identifier: "stimeo--progress",
    controller: ProgressController,
    page: gauge("progress", 0, 'data-stimeo--progress-indeterminate-value="true"'),
    changed: gauge("progress", 0, 'data-stimeo--progress-indeterminate-value="false"'),
    act: () => send("set", { value: 0 }),
    acted: ["0", "0", "100", "determinate", "0"],
    followed: ["0", "0", "100", "determinate", "0"],
  },
  {
    ...gauges("progress"),
    name: "progress of a length nobody knows",
    identifier: "stimeo--progress",
    controller: ProgressController,
    page: gauge("progress", 40, 'data-stimeo--progress-indeterminate-value="true"'),
    changed: gauge("progress", 40),
    derived: gauge("progress", 40, `data-stimeo--progress-indeterminate-value="true" ${WRONG}`),
    act: () => {},
    acted: ["40", null, "100", "indeterminate", ""],
    followed: ["40", "40", "100", "determinate", "0.4"],
  },
  {
    ...gauges("meter"),
    name: "meter",
    identifier: "stimeo--meter",
    controller: MeterController,
    page: gauge("meter", 40, 'data-stimeo--meter-high-value="60"'),
    changed: gauge("meter", 55, 'data-stimeo--meter-high-value="60"'),
    derived: gauge("meter", 40, `data-stimeo--meter-high-value="60" ${WRONG}`),
    act: () => send("set", { value: 70 }),
    acted: ["70", "70", "100", "high", "0.7"],
    followed: ["55", "55", "100", "medium", "0.55"],
    goesOn: () => {
      send("set", { value: 10 });
      expect(read("host", "data-state")).toEqual(["medium"]);
    },
  },
]);

defineStateAcrossMorphs([
  {
    ...splitters,
    name: "splitter the visitor moved",
    page: splitter(),
    changed: splitter("70"),
    derived: splitter("50", {
      own: 'style="--stimeo--resizable-fraction: 0.5"',
      bar: 'aria-valuenow="50" aria-valuemin="0" aria-valuemax="80"',
    }),
    act: () => {
      byId("bar").focus();
      typeKey(byId("bar"), "ArrowRight");
    },
    acted: ["51", null, "0.51", "51", "20", "100"],
    followed: ["70", null, "0.7", "70", "20", "100"],
    reports: ["reconcile"],
    goesOn: () => {
      typeKey(byId("bar"), "ArrowRight");
      expect(read("bar", "aria-valuenow")).toEqual(["52"]);
    },
  },
  {
    ...splitters,
    name: "splitter that is being dragged",
    page: splitter(),
    changed: splitter("70"),
    act: () => {
      point("down", 50);
      point("move", 60);
    },
    acted: ["60", "true", "0.6", "60", "20", "100"],
    // The browser lets go of the pointer as the separator moves.
    moved: ["60", null, "0.6", "60", "20", "100"],
    followed: ["70", "true", "0.7", "70", "20", "100"],
    reports: ["reconcile"],
  },
  {
    ...scopes,
    name: "focus scope the visitor entered",
    page: scope(),
    changed: scope('data-stimeo--focus-trap-value="false"'),
    derived: scope('data-focus-trapped="false"'),
    act: () => {
      byId("opener").focus();
      send("open");
    },
    acted: ["true", "true", "field"],
    followed: ["false", null, "opener"],
    reports: ["deactivate"],
    goesOn: () => {
      expect(cycles()).toBe(true);
      typeKey(byId("field"), "Escape");
      expect(read("host", "data-focus-trapped")).not.toEqual(["true"]);
      expect(cycles()).toBe(false);
    },
  },
  {
    ...scopes,
    name: "focus scope the visitor left",
    page: scope('data-stimeo--focus-trap-value="true"'),
    changed: scope(),
    act: () => {
      send("close");
      byId("opener").focus();
    },
    acted: ["false", null, "opener"],
    followed: [null, null, "opener"],
    goesOn: () => {
      expect(cycles()).toBe(false);
      send("open");
      expect(cycles()).toBe(true);
    },
  },
  {
    ...optimistics,
    name: "optimistic form that is sent",
    page: optimistic(),
    // The server renders what the visitor asked for, and the form is still under way.
    changed: optimistic({ off: "hidden", on: "" }),
    derived: optimistic({ own: 'aria-busy="false"' }),
    followed: ["true", "true", "", null],
    goesOn: () => {
      submission("end", false);
      expect(read("host", "data-optimistic")).toEqual([null]);
      expect([query("i").hidden, query("b").hidden]).toEqual([false, true]);
    },
  },
  {
    ...skeletons,
    name: "skeleton that is loading",
    page: skeleton(),
    changed: skeleton('aria-busy="false" data-state="ready"', { bones: "hidden", content: "" }),
    derived: skeleton('aria-busy="false"', { content: 'hidden="until-found"' }),
    act: nothing,
    acted: ["loading", "true", null, ""],
    followed: ["ready", "false", "", null],
    goesOn: () => {
      send("ready");
      expect(read("host", "data-state")).toEqual(["ready"]);
      expect(byId("content").hidden).toBe(false);
    },
  },
  {
    ...skeletons,
    name: "skeleton whose content is ready",
    page: skeleton(),
    changed: skeleton('aria-busy="true" data-state="loading"'),
    derived: skeleton('aria-busy="false"', { bones: "hidden" }),
    act: () => send("ready"),
    acted: ["ready", "false", "", null],
    followed: ["loading", "true", null, ""],
    goesOn: () => {
      send("reset");
      expect(read("host", "data-state")).toEqual(["loading"]);
      expect(byId("content").hidden).toBe(true);
    },
  },
  {
    ...networks,
    name: "network status that is online",
    act: nothing,
    acted: ["online", "", ""],
    followed: ["online", "", ""],
    goesOn: () => {
      connection(false);
      expect(read("offline", "hidden")).toEqual([null]);
    },
  },
  {
    ...networks,
    name: "network status that is offline",
    browser: () => connection(false),
    act: () => connection(false),
    acted: ["offline", null, ""],
    followed: ["offline", null, ""],
    goesOn: () => {
      connection(true);
      expect(read("offline", "hidden")).toEqual([""]);
      expect(read("online", "hidden")).toEqual([null]);
    },
  },
  {
    ...networks,
    name: "network status that is back online",
    act: () => {
      connection(false);
      connection(true);
    },
    acted: ["online", "", null],
    followed: ["online", "", null],
    goesOn: () => {
      connection(false);
      expect(read("online", "hidden")).toEqual([""]);
    },
  },
]);

// The browser's layout decides what these show, whatever the server renders.
defineStateAcrossMorphs([
  {
    name: "intersection",
    identifier: "stimeo--intersection",
    controller: IntersectionController,
    page: '<div id="host" HOST></div>',
    changed: `<div id="host" HOST data-intersecting="false" data-passed="true"
                   style="--stimeo--intersection-ratio: 0"></div>`,
    derived: '<div id="host" HOST style="color: red"></div>',
    act: () => place("on screen"),
    shows: () => [
      ...read("host", "data-intersecting", "data-passed"),
      property("host", "--stimeo--intersection-ratio"),
    ],
    acted: ["true", "false", "0.5"],
    followed: ["true", "false", "0.5"],
    goesOn: () => {
      place("above");
      expect(read("host", "data-intersecting", "data-passed")).toEqual(["false", "true"]);
    },
  },
  {
    name: "sticky observer",
    identifier: "stimeo--sticky-observer",
    controller: StickyObserverController,
    page: sticky(),
    changed: sticky('data-stuck="false"'),
    derived: sticky('data-stuck="mixed"'),
    act: () => place("above"),
    shows: () => read("bar", "data-stuck"),
    acted: ["true"],
    followed: ["true"],
    goesOn: () => {
      place("on screen");
      expect(read("bar", "data-stuck")).toEqual(["false"]);
    },
  },
  {
    name: "masonry",
    identifier: "stimeo--masonry",
    controller: MasonryController,
    page: masonry(),
    changed: masonry('data-column="3"', 'style="--stimeo--masonry-columns: 4"'),
    derived: masonry("", 'style="color: red"'),
    act: nothing,
    shows: () => [
      ...["one", "two"].flatMap((id) => read(id, "data-column")),
      property("host", "--stimeo--masonry-columns"),
    ],
    acted: ["0", "0", "1"],
    followed: ["0", "0", "1"],
  },
  {
    name: "aspect ratio",
    identifier: "stimeo--aspect-ratio",
    controller: AspectRatioController,
    page: '<div id="host" HOST data-stimeo--aspect-ratio-ratio-value="16/9"></div>',
    changed: '<div id="host" HOST data-stimeo--aspect-ratio-ratio-value="4/3"></div>',
    derived: `<div id="host" HOST data-stimeo--aspect-ratio-ratio-value="16/9"
                   style="--stimeo--aspect-ratio: 1"></div>`,
    act: nothing,
    shows: () => property("host", "--stimeo--aspect-ratio"),
    acted: "16 / 9",
    followed: "4 / 3",
  },
]);

describe.each([
  [
    "intersection",
    IntersectionController,
    "",
    () => place("on screen"),
    {
      "data-intersecting": "true",
      "data-passed": "false",
      style: "--stimeo--intersection-ratio: 0.5;",
    },
  ],
  [
    "sticky-observer",
    StickyObserverController,
    `<i data-stimeo--sticky-observer-target="sentinel"></i>
     <b data-shown data-stimeo--sticky-observer-target="element"></b>`,
    () => place("above"),
    { "data-stuck": "true" },
  ],
  [
    "masonry",
    MasonryController,
    '<b data-shown data-stimeo--masonry-target="item"></b>',
    nothing,
    { "data-column": "0" },
  ],
  [
    "aspect-ratio",
    AspectRatioController,
    "",
    nothing,
    { style: "--stimeo--aspect-ratio: 16 / 9;" },
    'data-stimeo--aspect-ratio-ratio-value="16/9"',
  ],
] as const)("%s without an id", (name, controller, content, act, shown, own?: string) => {
  let application: Application;
  const events: string[] = [];
  const page = (order: readonly string[]) => {
    const root = document.createElement("main");
    root.innerHTML = order
      .map((id) =>
        id === "box"
          ? `<section id="box"><div ${own ?? ""} data-controller="stimeo--${name}">${content}</div></section>`
          : `<section id="${id}"></section>`,
      )
      .join("");
    return root;
  };
  const host = () => query("#box > div");
  /** What the component wrote on the element that shows its state. */
  const written = () => {
    const element = host().querySelector("[data-shown]") ?? host();
    return Object.fromEntries(
      Object.keys(shown).map((attribute) => [attribute, element.getAttribute(attribute)]),
    );
  };
  const report = (event: Event) => events.push(event.type);

  beforeEach(async () => {
    document.body.replaceChildren(page(["box", "other"]));
    application = Application.start();
    application.register(`stimeo--${name}`, controller);
    await tick();
    act();
    await tick();
    expect(written()).toEqual(shown);
    for (const event of ("events" in controller && controller.events) || []) {
      document.addEventListener(`stimeo--${name}:${event}`, report);
    }
  });

  afterEach(() => {
    for (const event of ("events" in controller && controller.events) || []) {
      document.removeEventListener(`stimeo--${name}:${event}`, report);
    }
    events.length = 0;
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("shows what it showed inside a part of the page a morph moves", async () => {
    const connections = countConnections(controller);

    morphElement(query("main"), page(["other", "box"]));
    await tick();

    expect(connections()).not.toEqual([0, 0]);
    expect(written()).toEqual(shown);
    expect(events).toEqual([]);
  });

  it("leaves what it showed on a page the visitor leaves", async () => {
    const element = host();
    const markup = element.outerHTML;
    byId("box").remove();
    await tick();

    expect(element.outerHTML).toBe(markup);
  });

  it("shows its state again once it gets its identifier back", async () => {
    host().removeAttribute("data-controller");
    await tick();
    expect(Object.values(written()).filter(Boolean)).toEqual([]);

    host().setAttribute("data-controller", `stimeo--${name}`);
    await tick();
    act();
    await tick();

    expect(written()).toEqual(shown);
  });
});

/** A component in each row of a list, which the server renders alike in every row. */
interface Rows {
  readonly name: string;
  readonly identifier: string;
  readonly controller: ControllerConstructor;
  /** The component of one row; `id` is the attribute of the element its state is on. */
  readonly render: (id: string) => string;
  /** Moves the component off what the server rendered. */
  readonly act: (row: Element) => void;
  readonly shows: (row: Element) => unknown;
  readonly acted: unknown;
  readonly rendered: unknown;
}

/** The component's element in `row`. */
const hostIn = (row: Element) => query("[data-controller]", row);

const ROWS: readonly Rows[] = [
  {
    name: "skeleton",
    identifier: "stimeo--skeleton",
    controller: SkeletonController,
    render: (id) => `
      <div ${id} data-controller="stimeo--skeleton" aria-busy="true"
           data-action="ready->stimeo--skeleton#ready">
        <div class="bones" aria-hidden="true" data-stimeo--skeleton-target="placeholder"></div>
        <div class="content" hidden data-stimeo--skeleton-target="content">Results</div>
      </div>`,
    act: (row) => void hostIn(row).dispatchEvent(new CustomEvent("ready")),
    shows: (row) => [
      hostIn(row).getAttribute("data-state"),
      hostIn(row).getAttribute("aria-busy"),
      query(".bones", row).hidden,
      query(".content", row).hidden,
    ],
    acted: ["ready", "false", true, false],
    rendered: ["loading", "true", false, true],
  },
  {
    name: "optimistic form",
    identifier: "stimeo--optimistic",
    controller: OptimisticController,
    render: (id) => `
      <div ${id} data-controller="stimeo--optimistic">
        <i data-stimeo--optimistic-target="hide">Like</i>
        <b hidden data-stimeo--optimistic-target="show">Liked</b>
      </div>`,
    act: (row) => void hostIn(row).dispatchEvent(new CustomEvent("turbo:submit-start")),
    shows: (row) => [
      hostIn(row).getAttribute("data-optimistic"),
      hostIn(row).getAttribute("aria-busy"),
      query("i", row).hidden,
      query("b", row).hidden,
    ],
    acted: ["true", "true", true, false],
    rendered: [null, null, false, true],
  },
];

describe.each(ROWS)("$name in the rows of a list", (fixture) => {
  let application: Application;

  const render = (names: string, identified: boolean) => {
    const list = document.createElement("ul");
    list.id = "list";
    list.innerHTML = [...names]
      .map((name) => {
        const [row, state] = identified ? [`id="row-${name}"`, `id="state-${name}"`] : ["", ""];
        return `<li ${row}><h3>${name}</h3>${fixture.render(state)}</li>`;
      })
      .join("");
    return list;
  };
  const shown = () =>
    [...byId("list").children].map((row) => [query("h3", row).textContent, fixture.shows(row)]);

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  describe.each([
    ["the server renders them again", "ABC", "ABC"],
    ["the first one goes", "ABC", "BC"],
    ["two change places", "ABC", "BAC"],
    ["the only one gives way to another", "A", "B"],
  ])("where %s", (_, before, after) => {
    it.each([
      ["keeps the state of the row it is in with an id", true],
      ["follows the server without one", false],
    ])("%s", async (_, identified) => {
      document.body.replaceChildren(render(before, identified));
      application = Application.start();
      application.register(fixture.identifier, fixture.controller);
      await tick();
      fixture.act(byId("list").children[0] as Element);
      expect(shown()[0]).toEqual(["A", fixture.acted]);

      morphElement(byId("list"), render(after, identified));
      await tick();

      const { acted, rendered } = fixture;
      expect(shown()).toEqual(
        [...after].map((name) => [name, identified && name === "A" ? acted : rendered]),
      );
    });
  });
});

describe("a component whose content changes with its state, across Turbo morphs", () => {
  let application: Application;
  const events: string[] = [];
  const report = ({ type }: Event) => events.push(type);

  /** Mounts `html` as the page's only content and connects `controller` to `#host`. */
  const mount = async (html: string, identifier: string, controller: ControllerConstructor) => {
    document.body.innerHTML = `<main id="page">${html.replace("HOST", `data-controller="${identifier}"`)}</main>`;
    application = Application.start();
    application.register(identifier, controller);
    await tick();
  };
  const morph = async (html: string, identifier: string) => {
    const page = document.createElement("main");
    page.id = "page";
    page.innerHTML = html.replace("HOST", `data-controller="${identifier}"`);
    morphElement(byId("page"), page);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    vi.useRealTimers();
    document.removeEventListener("stimeo--skeleton:ready", report);
    events.length = 0;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  const waiting = (state: string, id = 'id="host"') =>
    skeleton(state, { wait: 30 }).replace('id="host"', id);

  it.each([
    ["keeps the wait of a skeleton whose content arrived", 'aria-busy="true"', 'id="host"', 1],
    ["ends it where the server renders the content", 'data-state="ready"', 'id="host"', 0],
    ["ends it where the element can stand for another item", 'aria-busy="true"', "", 0],
  ])("%s", async (_, state, id, reveals) => {
    // The wait runs on a mocked clock, so a slow machine cannot use it up before the morph.
    vi.useFakeTimers();
    const settled = async (step: Promise<void>) => {
      await vi.advanceTimersByTimeAsync(0);
      await step;
    };
    await settled(mount(waiting('aria-busy="true"', id), "stimeo--skeleton", SkeletonController));
    document.addEventListener("stimeo--skeleton:ready", report);
    query("[data-controller]").dispatchEvent(new CustomEvent("ready"));
    expect(query("[data-controller]").dataset.state).toBe("loading");

    await settled(morph(waiting(state, id), "stimeo--skeleton"));
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(60);

    expect(events).toHaveLength(reveals);
  });

  describe.each([
    ["progress", ProgressController],
    ["meter", MeterController],
  ] as const)("%s", (kind, controller) => {
    const identifier = `stimeo--${kind}`;
    const spoken = `data-${identifier}-value-text-value="{value} of 100"`;
    const own = () => query("[data-controller]");

    it("says the value it kept in words", async () => {
      await mount(gauge(kind, 40, spoken), identifier, controller);
      send("set", { value: 70 });
      for (const _ of [1, 2]) await morph(gauge(kind, 40, spoken), identifier);
      expect(own().getAttribute("aria-valuetext")).toBe("70 of 100");
    });

    it("shows the server's value where nothing tells it apart", async () => {
      await mount(gauge(kind, 40, "", ""), identifier, controller);
      own().dispatchEvent(new CustomEvent("set", { detail: { value: 70 } }));
      await morph(gauge(kind, 40, "", ""), identifier);
      expect(own().getAttribute("aria-valuenow")).toBe("40");
      expect(own().style.getPropertyValue(`--${identifier}-ratio`)).toBe("0.4");
    });

    it("gives everything back with its identifier, and keeps it on a page that leaves", async () => {
      const page = gauge(kind, 40).replace("HOST", "").trim();
      await mount(gauge(kind, 40), identifier, controller);
      send("set", { value: 70 });
      const host = byId("host");
      const parent = host.parentElement as HTMLElement;
      host.remove();
      await tick();
      expect(host.getAttribute(`data-${identifier}-value-value`)).toBe("70");
      expect(host.getAttribute("aria-valuenow")).toBe("70");

      parent.append(host);
      await tick();
      host.removeAttribute("data-controller");
      await tick();
      if (host.getAttribute("style") === "") host.removeAttribute("style");
      const server = document.createElement("div");
      server.innerHTML = page;
      expect(host.isEqualNode(server.firstElementChild), host.outerHTML).toBe(true);
    });
  });

  it.each([
    {
      identifier: "stimeo--resizable",
      controller: ResizableController,
      before: splitter(),
      after: splitter("70"),
      shows: () => read("bar", "aria-valuenow"),
      shown: ["50", "70"],
    },
    {
      identifier: "stimeo--carousel",
      controller: CarouselController,
      before: slideshow(),
      after: slideshow({ active: 3 }),
      shows: () => [query('[data-state="active"]').id],
      shown: ["s1", "s3"],
    },
  ])("$identifier reports the server's position once, also as the morph moves it", async (it) => {
    const { identifier, controller, before, after, shows, shown } = it;
    const at = (first: string, second = "") =>
      `<div id="first">${first}</div><div id="second">${second}</div>`;
    document.addEventListener(`${identifier}:reconcile`, report);
    const seen = [];
    for (const page of [at(after), at("", after)]) {
      await mount(at(before), identifier, controller);
      seen.push(shows());
      await morph(page, identifier);
      seen.push(shows(), events.splice(0));
      disconnectAndStopApplication(application);
    }
    document.removeEventListener(`${identifier}:reconcile`, report);

    const [start, moved] = shown;
    const told = [`${identifier}:reconcile`];
    expect(seen).toEqual([[start], [moved], told, [start], [moved], told]);
  });

  describe("progress whose server declares a value and whether it is known", () => {
    const identifier = "stimeo--progress";
    const load = (value: number, own = "") => gauge("progress", value, own);
    const unknown = `data-${identifier}-indeterminate-value="true"`;
    const known = `data-${identifier}-indeterminate-value="false"`;
    const shows = () => read("host", "data-state", "aria-valuenow");

    it.each([
      ["another value, not known either", load(70, unknown), ["indeterminate", null]],
      ["the value it has, not known either", load(40, unknown), ["indeterminate", null]],
      ["the same value, known by now", load(0, known), ["determinate", "0"]],
      ["the same", load(0, unknown), ["determinate", "40"]],
    ])("shows both as the server has them for %s", async (_, page, shown) => {
      await mount(load(0, unknown), identifier, ProgressController);
      send("set", { value: 40 });
      expect(shows()).toEqual(["determinate", "40"]);

      for (const next of [page, page, `<div>${page}</div>`]) {
        await morph(next, identifier);
        expect(shows()).toEqual(shown);
      }
    });

    it("shows the server's as the morph that renders one anew moves it", async () => {
      await mount(load(0, unknown), identifier, ProgressController);
      send("set", { value: 40 });

      // The value is on the page already, so that no attribute changes.
      await morph(`<div>${load(40, unknown)}</div>`, identifier);

      expect(shows()).toEqual(["indeterminate", null]);
    });

    it("holds the next value against what the server has rendered by then", async () => {
      await mount(load(0, unknown), identifier, ProgressController);
      send("set", { value: 40 });
      await morph(load(70), identifier);
      expect(shows()).toEqual(["determinate", "70"]);
      send("set", { value: 80 });

      for (const _ of [1, 2]) await morph(load(70), identifier);
      expect(shows()).toEqual(["determinate", "80"]);

      await morph(`<div>${load(70, unknown)}</div>`, identifier);
      expect(shows()).toEqual(["indeterminate", null]);
    });
  });

  describe("carousel", () => {
    const identifier = "stimeo--carousel";
    const reports: string[] = [];
    const record = ({ type }: Event) => reports.push(type.slice(identifier.length + 1));
    const names = CarouselController.events.map((name) => `${identifier}:${name}`);
    beforeEach(() => {
      reports.length = 0;
      for (const name of names) document.addEventListener(name, record);
    });
    afterEach(() => {
      for (const name of names) document.removeEventListener(name, record);
    });

    it("keeps the Tab stop the arrow keys moved, until the slide changes", async () => {
      await mount(slideshow(), identifier, CarouselController);
      byId("p1").focus();
      typeKey(byId("p1"), "ArrowRight");
      const stops = () => [1, 2, 3].map((slide) => read(`p${slide}`, "tabindex")[0]);
      expect(stops()).toEqual(["-1", "0", "-1"]);

      expect(await changedAttributes(byId("host"), () => morph(slideshow(), identifier))).toEqual(
        [],
      );
      expect(stops()).toEqual(["-1", "0", "-1"]);

      await morph(slideshow({ selected: 3 }), identifier);
      expect(stops()).toEqual(["-1", "-1", "0"]);
    });

    it("goes on turning a carousel the user started", async () => {
      await mount(slideshow({ autoplay: rotation("false") }), identifier, CarouselController);
      byId("toggle").click();
      expect(reports).toEqual(["play"]);

      for (const _ of [1, 2]) await morph(slideshow({ autoplay: rotation("false") }), identifier);
      expect(reports).toEqual(["play"]);
      expect(read("host", "data-state")).toEqual(["playing"]);

      await morph(slideshow(), identifier);
      expect(reports).toEqual(["play", "pause"]);
      expect(read("toggle", "aria-pressed")).toEqual(["false"]);
    });

    it("shows the slide the server marks current, over the one the user moved to", async () => {
      await mount(slideshow({ active: 1 }), identifier, CarouselController);
      byId("on").click();

      await morph(slideshow({ active: 3 }), identifier);

      expect(showsSlides()).toEqual([AWAY, AWAY, CURRENT]);
    });

    it("shows the server's slide where nothing tells the slides apart", async () => {
      await mount(slideshow({ plain: true }), identifier, CarouselController);
      byId("on").click();
      reports.length = 0;

      await morph(slideshow({ plain: true }), identifier);

      const targets = [...document.querySelectorAll(`[data-${identifier}-target="slide"]`)];
      expect(targets.map((slide) => slide.getAttribute("data-state"))).toEqual([
        "active",
        "inactive",
        "inactive",
      ]);
      expect(reports).toEqual(["reconcile"]);
    });
  });

  describe.each(buttonRows)("the Tab stop of %s", (identifier, controller, target) => {
    const stops = () =>
      [...document.querySelectorAll("button")].map((button) => button.getAttribute("tabindex"));
    const step = (from: number) => {
      const button = document.querySelectorAll("button")[from] as HTMLButtonElement;
      button.focus();
      typeKey(button, "ArrowRight");
    };

    it("is the server's where nothing tells the buttons apart", async () => {
      await mount(buttons(identifier, target, 1, true), identifier, controller);
      step(0);
      (document.activeElement as HTMLElement).blur();
      expect(stops()).toEqual(["-1", "0", "-1"]);

      await morph(buttons(identifier, target, 1, true), identifier);

      expect(stops()).toEqual(["0", "-1", "-1"]);
    });

    it("stays single while a button's target attribute is away for a moment", async () => {
      await mount(buttons(identifier, target), identifier, controller);
      const first = byId("b1");
      const name = `data-${identifier}-target`;

      first.removeAttribute(name);
      step(1);
      first.setAttribute(name, target);
      await tick();

      expect(stops()).toEqual(["-1", "-1", "0"]);
    });

    it("leaves out a button that lost the attribute while the row was off the page", async () => {
      await mount(buttons(identifier, target), identifier, controller);
      const [host, page] = [byId("host"), byId("page")];
      const second = byId("b2");
      host.remove();
      await tick();
      second.removeAttribute(`data-${identifier}-target`);
      page.append(host);
      await tick();

      step(0);

      expect(document.activeElement).toBe(byId("b3"));
      expect(second.hasAttribute("tabindex")).toBe(false);
    });
  });

  describe("count under way", () => {
    const identifier = "stimeo--count-up";
    const ticker = () => byId("host").querySelector<HTMLElement>("[role=img]");
    // happy-dom runs a frame as soon as it can, thousands of them in the time of a real one.
    beforeEach(() => {
      vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((frame) =>
        Number(setTimeout(() => frame(performance.now()), 8)),
      );
      vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => clearTimeout(id));
    });
    const start = async (page: string) => {
      await mount(page, identifier, CountUpController);
      send("start");
      await delay(40);
      expect(ticker()?.getAttribute("aria-label")).toContain("1,200");
      byId("host").addEventListener(`${identifier}:end`, (event) => {
        events.push(JSON.stringify((event as CustomEvent).detail));
      });
    };

    it("goes on counting through a morph that renders the same number", async () => {
      await start(counted("1,200", "", 60_000));
      const shown = ticker();
      const page = counted("1,200", "", 60_000);

      const changed = await changedAttributes(byId("host"), () => morph(page, identifier));

      expect(changed).toEqual([]);
      expect(ticker()).toBe(shown);
      expect(byId("host").querySelectorAll("[role=img]")).toHaveLength(1);
      expect(byId("host").textContent?.trim()).toBe(`${shown?.textContent} users`);
      expect(byId("host").textContent).not.toContain("1,200");
    });

    it("goes on counting in the container a morph moves it into", async () => {
      const page = counted("1,200", "", 60_000);
      await start(page);
      const [host, shown] = [byId("host"), ticker()];

      await morph(`<section id="next">${page}</section>`, identifier);

      expect(byId("next").firstElementChild).toBe(host);
      expect(ticker()).toBe(shown);
      expect(host.hasAttribute("data-count-up-done")).toBe(false);
      const before = shown?.textContent;
      await delay(120);
      expect(ticker()?.textContent).not.toBe(before);
      expect(events).toEqual([]);
    });

    it("takes what else the server renders on the element meanwhile", async () => {
      await start(counted("1,200", "", 60_000));

      await morph(counted("1,200", 'class="fresh"', 60_000), identifier);

      expect(byId("host").className).toBe("fresh");
      expect(ticker()).not.toBeNull();
    });

    it("tells its number from an element the server renders ahead of it", async () => {
      await start(counted("1,200", "", 60_000));
      const shown = ticker();

      await morph(counted("<span>Over </span>1,200", "", 60_000), identifier);

      expect(ticker()).toBe(shown);
      expect(byId("host").textContent).toBe(`Over ${shown?.textContent} users`);
    });

    it("shows a number the server changed at once, and ends with that one", async () => {
      await start(counted("1,200", "", 200));

      await morph(counted("1,500", "", 200), identifier);
      expect(byId("host").textContent?.trim()).toBe("1,500 users");
      expect(ticker()).toBeNull();

      await delay(260);
      expect(byId("host").textContent?.trim()).toBe("1,500 users");
      expect(events).toEqual(['{"value":1500}']);
    });

    it("shows the server's number where the element can stand for another one", async () => {
      const page = counted("1,200", "", 60_000).replace('id="host"', "");
      await mount(page, identifier, CountUpController);
      const host = query("[data-controller]");
      host.dispatchEvent(new CustomEvent("start"));
      await delay(40);

      await morph(page, identifier);

      expect(host.textContent?.trim()).toBe("1,200 users");
    });
  });

  it("shows a bar that comes back later, whatever it was when it left", async () => {
    await mount(bar(), "stimeo--scroll-visibility", ScrollVisibilityController);
    for (const top of [200, 500]) await scrollPage(top);
    const host = byId("host");
    expect(read("bar", "hidden")).toEqual([""]);

    host.remove();
    await tick();
    byId("page").append(host);
    await tick();

    expect(read("bar", "hidden")).toEqual([null]);
  });

  describe("form with unsaved changes", () => {
    const identifier = "stimeo--dirty-form";
    const fields = (title = "Plan", extra = "") => `
      <form id="host" HOST>
        <input id="title" name="title" value="${title}">
        <input id="note" name="note" value="Note">
        ${extra}
      </form>`;
    /** Changes a field the way the user does. */
    const edit = (id: string, change: (field: HTMLInputElement) => void) => {
      change(byId(id) as HTMLInputElement);
      byId(id).dispatchEvent(new Event("input", { bubbles: true }));
    };
    const type = (id: string, value: string) => {
      edit(id, (field) => {
        field.value = value;
      });
    };
    /** Whether leaving the page asks first. */
    const asks = () => {
      const leaving = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      return leaving.defaultPrevented;
    };
    const start = async (html: string) => {
      await mount(html, identifier, DirtyFormController);
      document.addEventListener(`${identifier}:dirty`, reportDirty);
    };
    const reportDirty = (event: Event) =>
      events.push(`dirty ${(event as CustomEvent<{ dirty: boolean }>).detail.dirty}`);
    /** Keeps a morph off a field, as the field's own component or the page can. */
    const keep = (id: string) =>
      byId(id).addEventListener("turbo:before-morph-element", (event) => event.preventDefault());

    afterEach(() => document.removeEventListener(`${identifier}:dirty`, reportDirty));

    it("stays marked while a field holds what the user typed", async () => {
      await start(fields());
      keep("title");
      type("title", "Mine");
      events.length = 0;

      const changed = await changedAttributes(byId("page"), async () => {
        for (const _ of [1, 2]) await morph(fields(), identifier);
      });

      expect(changed).toEqual([]);
      expect(events).toEqual([]);
      expect(asks()).toBe(true);
      type("title", "Plan");
      expect(read("host", "data-dirty")).toEqual([null]);
    });

    it("stays marked where nothing tells the form apart", async () => {
      const page = fields().replace('id="host"', "");
      await start(page);
      keep("title");
      type("title", "Mine");

      await morph(page, identifier);

      expect(query("[data-controller]").getAttribute("data-dirty")).toBe("true");
    });

    it("stays marked while a check box alone holds an edit", async () => {
      const page = fields(
        "Plan",
        '<input id="done" type="checkbox" name="done" value="1" checked>',
      );
      await start(page);
      keep("done");
      edit("done", (field) => {
        field.checked = false;
      });

      await morph(page, identifier);

      expect(read("host", "data-dirty")).toEqual(["true"]);
    });

    it("stays marked where the server changes another field", async () => {
      await start(fields());
      keep("title");
      type("title", "Mine");

      await morph(fields("Plan", '<input name="more" value="More">'), identifier);

      expect(read("host", "data-dirty")).toEqual(["true"]);
      expect(asks()).toBe(true);
    });

    it.each<[string, string, (field: HTMLInputElement) => void]>([
      ["text field", "", () => {}],
      [
        "text area",
        '<textarea id="field" name="body">Body</textarea>',
        (field) => {
          field.value = "Mine";
        },
      ],
      [
        "check box",
        '<input id="field" type="checkbox" name="done" checked>',
        (field) => {
          field.checked = false;
        },
      ],
      [
        "list",
        `<select id="field" name="size"><option>S</option><option id="medium">M</option></select>`,
        (field) => {
          field.value = "M";
        },
      ],
      [
        "list of several",
        `<select id="field" name="sizes" multiple><option selected>S</option><option>M</option></select>`,
        (field) => {
          for (const option of (field as unknown as HTMLSelectElement).options) {
            option.selected = true;
          }
        },
      ],
    ])("lets go of the page once the morph put a %s back", async (_, extra, change) => {
      await start(fields("Plan", extra));
      type("title", "Mine");
      if (extra) edit("field", change);
      events.length = 0;

      await morph(fields("Theirs", extra), identifier);

      expect((byId("title") as HTMLInputElement).value).toBe("Theirs");
      expect(read("host", "data-dirty")).toEqual([null]);
      expect(events).toEqual(["dirty false"]);
      expect(asks()).toBe(false);
    });

    it("counts what the server rendered as saved", async () => {
      await start(fields());

      await morph(fields("Theirs"), identifier);
      expect(events).toEqual([]);
      type("title", "Mine");
      type("title", "Theirs");

      expect(events).toEqual(["dirty true", "dirty false"]);
    });

    describe("a field the morph does not reach", () => {
      const hint = (text = "Tell us") => `<p id="hint">${text}</p>`;
      const stars = (kept = "", text?: string) =>
        fields(
          "Plan",
          `<div ${kept}><input id="stars" type="hidden" value="0"></div>${hint(text)}`,
        );
      /** Redraws the sentence below the fields alone, as a Stream does. */
      const redrawHint = async () => {
        const next = document.createElement("div");
        next.innerHTML = hint("Saved elsewhere");
        morphElement(byId("hint"), next.firstElementChild as Element);
        await tick();
      };

      it.each([
        ["beside what is redrawn", "", redrawHint],
        [
          "the page keeps",
          "data-turbo-permanent",
          () => morph(stars("data-turbo-permanent", "Next"), identifier),
        ],
      ])("still holds what a component put into its hidden field: %s", async (_, kept, redraw) => {
        await start(stars(kept));
        type("stars", "4");
        events.length = 0;

        for (const _ of [1, 2]) await redraw();

        expect(events).toEqual([]);
        expect(read("host", "data-dirty")).toEqual(["true"]);
        expect(asks()).toBe(true);
        type("stars", "0");
        expect(events).toEqual(["dirty false"]);
      });

      const row = (name: string) => `<p id="row-${name}"><input name="rows" value="${name}"></p>`;
      const changed = () => byId("host").dispatchEvent(new Event("change", { bubbles: true }));
      it.each<[string, (list: HTMLElement) => void, (list: HTMLElement) => void]>([
        [
          "added",
          (list) => list.insertAdjacentHTML("afterbegin", row("c")),
          (list) => list.firstElementChild?.remove(),
        ],
        [
          "took out",
          (list) => byId("row-a").replaceWith(list.ownerDocument.createComment("a")),
          () => {},
        ],
        ["took out at the end", (list) => list.lastElementChild?.remove(), () => {}],
        ["moved", (list) => list.append(byId("row-a")), (list) => list.prepend(byId("row-a"))],
      ])("is still one the user %s", async (what, change, undo) => {
        await start(fields("Plan", `<div id="rows">${row("a")}${row("b")}</div>${hint()}`));
        change(byId("rows"));
        changed();
        events.length = 0;

        await redrawHint();

        expect(events).toEqual([]);
        expect(asks()).toBe(true);
        undo(byId("rows"));
        changed();
        expect(asks()).toBe(what.startsWith("took out"));
      });

      it("is not saved by a submission that comes to nothing in the task of the morph", async () => {
        await start(fields("Plan", `<div id="rows">${row("a")}</div>${hint()}`));
        byId("rows").insertAdjacentHTML("beforeend", row("b"));
        byId("host").dispatchEvent(new Event("submit"));

        await redrawHint();
        changed();

        expect(asks()).toBe(true);
        byId("row-b").remove();
        changed();
        expect(asks()).toBe(false);
      });

      it("is not missed once the server renders the form without it", async () => {
        const page = (...names: string[]) => fields("Plan", names.map(row).join(""));
        await start(page("a", "b"));
        byId("row-a").remove();
        changed();
        expect(asks()).toBe(true);

        await morph(page("b"), identifier);

        expect(asks()).toBe(false);
      });
    });

    /** Reloads the frame that `id` stands for by morph, as Turbo does: it announces the frame alone. */
    const reload = async (id: string, html: string) => {
      const next = document.createElement("div");
      next.innerHTML = html.replace("HOST", `data-controller="${identifier}"`);
      const detail = { currentElement: byId(id), newElement: next };
      byId(id).dispatchEvent(
        new CustomEvent("turbo:before-frame-morph", { bubbles: true, detail }),
      );
      morphContent(byId(id), next);
      await tick();
    };

    it.each<[string, (html: string) => Promise<void>]>([
      ["page", (html) => morph(html, identifier)],
      ["frame", (html) => reload("page", html)],
    ])("keeps the edit in a field that a portal holds outside the form: %s", async (_, redraw) => {
      const page = fields(
        "Plan",
        `<div data-controller="stimeo--portal"><div id="panel" data-stimeo--portal-target="content">
          <input id="step" name="step" value="Step"></div></div>`,
      );
      await start(page);
      // A form lists a field that names it wherever the field is, which happy-dom does not do.
      Object.defineProperty(byId("host"), "elements", {
        get: () => document.querySelectorAll("input"),
      });
      application.register("stimeo--portal", PortalController);
      await tick();
      expect(byId("panel").parentElement).toBe(document.body);
      const step = byId("step") as HTMLInputElement;
      keep("step");
      step.value = "Mine";
      type("title", "Mine");
      events.length = 0;

      for (const _ of [1, 2]) await redraw(page);

      expect(byId("panel").parentElement).toBe(document.body);
      expect([(byId("title") as HTMLInputElement).value, step.value]).toEqual(["Plan", "Mine"]);
      expect(events).toEqual([]);
      expect(asks()).toBe(true);
      step.value = "Step";
      type("title", "Plan");
      expect(asks()).toBe(false);
    });

    it("counts what a frame adds where it held nothing as saved", async () => {
      await start(fields("Plan", '<div id="rows"></div>'));
      type("title", "Mine");

      await reload("rows", '<input name="rows" value="a">');
      expect(asks()).toBe(true);

      type("title", "Plan");
      expect(asks()).toBe(false);
    });

    describe("a Stream that redraws the rows of the form alone", () => {
      const row = (name: string, inside = `<input name="rows" value="${name}">`) =>
        `<p id="row-${name}">${inside}</p>`;
      const redrawRows = async (html: string) => {
        const next = document.createElement("div");
        next.innerHTML = html;
        morphContent(byId("rows"), next);
        await tick();
      };
      const page = (rows: string) => fields("Plan", `<div id="rows">${rows}</div>`);

      it.each([
        ["one", row("b")],
        ["several", row("b") + row("c")],
        ["one without a row", '<input name="rows" value="b">'],
      ])("counts what it adds ahead of the others as saved: %s", async (_, added) => {
        await start(page(row("a")));
        type("title", "Mine");

        await redrawRows(`${added} ${row("a")}`);
        expect(asks()).toBe(true);

        type("title", "Plan");
        expect(asks()).toBe(false);
      });

      it.each([
        ["behind", ["step", "a"], ["a", "step"]],
        ["ahead of", ["a", "step"], ["step", "a"]],
      ])("leaves the edit in a field it moves %s the others", async (_, first, second) => {
        const kept = '<input id="step" name="rows" value="Step" data-turbo-permanent>';
        const rowsOf = (names: string[]) =>
          names.map((name) => (name === "step" ? row(name, kept) : row(name))).join("");
        await start(page(rowsOf(first)));
        type("step", "Mine");
        await tick();

        await redrawRows(rowsOf(second));

        expect(Array.from(byId("rows").children, ({ id }) => id)).toEqual(
          second.map((name) => `row-${name}`),
        );
        expect((byId("step") as HTMLInputElement).value).toBe("Mine");
        expect(asks()).toBe(true);
        type("step", "Step");
        expect(asks()).toBe(false);
      });

      it("counts what the server rendered in a field that it moves as saved, under the edit", async () => {
        const step = row("step", '<input id="step" name="rows" value="Step">');
        await start(page(step + row("a")));
        type("step", "Mine");
        await tick();
        // A component puts the edit back once the morph is over.
        byId("step").addEventListener("turbo:morph-element", () => {
          queueMicrotask(() => {
            (byId("step") as HTMLInputElement).value = "Mine";
          });
        });

        await redrawRows(row("a") + step.replace('"Step"', '"Theirs"'));

        expect(asks()).toBe(true);
        type("step", "Theirs");
        expect(asks()).toBe(false);
      });
    });

    describe("an order the user gave the rows", () => {
      /** A row for each letter of `names`, with one field in it. */
      const rows = (names: string, attributes: (name: string) => string = () => "") =>
        [...names]
          .map((n) => `<p id="row-${n}"><input name="rows[]" value="${n}" ${attributes(n)}></p>`)
          .join("");
      const page = (names: string, attributes?: (name: string) => string) =>
        fields("Plan", `<div id="rows">${rows(names, attributes)}</div>`);
      const order = (id = "rows") =>
        Array.from(byId(id).children, (child) => child.id.slice(4)).join("");
      const arrange = (list: Element, names: string) =>
        list.append(...[...names].map((n) => list.querySelector(`#row-${n}`) as Element));
      /** Has the user put the rows into the order `names`, which the page reports as a change. */
      const sort = (names: string, id = "rows") => {
        arrange(byId(id), names);
        byId("host").dispatchEvent(new Event("change", { bubbles: true }));
      };
      /**
       * Has a component of the list keep the order the page shows, as one does that tells the
       * server's older order from a newer one: in the server's list, or once the morph is over.
       */
      const keepOrder = (id = "rows") => keepOrderOf(order(id), id);
      const keepOrderOf = (names: string, id = "rows") => {
        byId(id).addEventListener("turbo:before-morph-element", (event) => {
          const { newElement } = (event as CustomEvent<{ newElement?: Element }>).detail;
          if (event.target === byId(id) && newElement) arrange(newElement, names);
          else queueMicrotask(() => arrange(byId(id), names));
        });
      };

      const markClean = () => {
        const controller = application.getControllerForElementAndIdentifier(
          byId("host"),
          identifier,
        ) as DirtyFormController;
        controller.markClean();
      };
      /** The rows outside the form, which lists their fields by the `form` attribute of each. */
      const around = (names: string, attributes?: (name: string) => string) =>
        `${fields()}<div id="rows">${rows(names, attributes)}</div>`;
      const startAround = async (names: string, attributes?: (name: string) => string) => {
        await start(around(names, attributes));
        const all = { get: () => document.querySelectorAll("input") };
        Object.defineProperty(byId("host"), "elements", all);
        markClean();
      };

      const WAYS: [string, (html: string) => Promise<void>][] = [
        ["page", (html) => morph(html, identifier)],
        ["frame", (html) => reload("page", html)],
        [
          "content of the list",
          async (html) => {
            const next = document.createElement("template");
            next.innerHTML = html;
            morphContent(byId("rows"), next.content.querySelector("#rows") as Element);
            await tick();
          },
        ],
      ];

      describe.each(WAYS)("as the server renders the %s", (_, redraw) => {
        it("is still a change where a component keeps it", async () => {
          await start(page("abc"));
          sort("bca");
          keepOrder();
          events.length = 0;

          for (const _ of [1, 2]) await redraw(page("abc"));

          expect(order()).toBe("bca");
          expect(events).toEqual([]);
          expect(asks()).toBe(true);
          sort("abc");
          expect(events).toEqual(["dirty false"]);
        });

        it("is still a change in a list outside the form, where the form was not told", async () => {
          await startAround("abc");
          type("title", "Mine");
          arrange(byId("rows"), "bca");
          await tick();
          keepOrder();

          await redraw(around("abc"));
          type("title", "Plan");

          expect(order()).toBe("bca");
          expect(asks()).toBe(true);
          arrange(byId("rows"), "abc");
          type("title", "Plan");
          expect(asks()).toBe(false);
        });

        it("is no change where the page gives a list outside the form an order of its own", async () => {
          await startAround("abc");
          const rank = () => arrange(byId("rows"), "cba");
          rank();
          byId("page").addEventListener("turbo:before-morph-element", () => queueMicrotask(rank));
          markClean();
          type("title", "Mine");
          keep("title");

          await redraw(around("abc"));
          type("title", "Plan");

          expect(order()).toBe("cba");
          expect(asks()).toBe(false);
        });

        it("is no change where a component gives it in answer to the morph", async () => {
          await start(page("abc"));
          keep("title");
          type("title", "Mine");
          byId("rows").addEventListener("turbo:before-morph-element", () =>
            queueMicrotask(() => arrange(byId("rows"), "cba")),
          );

          await redraw(page("abc"));

          expect(order()).toBe("cba");
          expect(asks()).toBe(true);
          type("title", "Plan");
          expect(asks()).toBe(false);
        });

        it("ends at the order a component gave the rows before, where the form was not told", async () => {
          await start(page("bca"));
          type("title", "Mine");
          arrange(byId("rows"), "cba");
          await tick();
          keepOrder();

          await redraw(page("abc"));
          type("title", "Plan");

          expect(order()).toBe("cba");
          expect(asks()).toBe(true);
          sort("bca");
          expect(asks()).toBe(false);
        });

        it("is saved where the server renders it too", async () => {
          await start(page("abc"));
          sort("bca");
          keepOrder();

          await redraw(page("bca"));

          expect(order()).toBe("bca");
          expect(asks()).toBe(false);
          sort("abc");
          expect(asks()).toBe(true);
        });

        it("goes where the page shows the server's order", async () => {
          await start(page("abc"));
          sort("bca");

          await redraw(page("cab"));

          expect(order()).toBe("cab");
          expect(asks()).toBe(false);
        });

        it("is still a change beside another one, where the form was not told of it", async () => {
          await start(page("abc"));
          type("title", "Mine");
          arrange(byId("rows"), "bca");
          await tick();
          keepOrder();

          await redraw(page("abc"));
          type("title", "Plan");

          expect(order()).toBe("bca");
          expect(asks()).toBe(true);
          sort("abc");
          expect(asks()).toBe(false);
        });

        it.each([
          ["as the morph starts", async () => {}],
          ["before that", tick],
        ])("is no change where a component gave it %s", async (_, wait) => {
          await start(page("abc"));
          arrange(byId("rows"), "bca");
          await wait();
          keepOrder();

          await redraw(page("abc"));

          expect(order()).toBe("bca");
          expect(asks()).toBe(false);
          type("title", "Mine");
          type("title", "Plan");
          expect(asks()).toBe(false);
        });
      });

      describe.each(WAYS.slice(0, 2))(
        "beside other fields, as the server renders the %s",
        (_, redraw) => {
          /** The rows, which a component keeps, and two more lists, which none does. */
          const lists = (names: string, second = "xyz", third = "pq", ahead = "", last = "") =>
            fields(
              "Plan",
              `${ahead}<div id="rows">${rows(names)}</div>
             <div id="second">${rows(second)}</div><div id="third">${rows(third)}</div>${last}`,
            );
          const field = (n: string) => `<p id="${n}"><input name="${n}" value="${n}"></p>`;

          it.each<[string, string]>([
            ["another list is in a new order", lists("abc", "zxy")],
            ["a row is in another list", lists("abc", "yz", "pqx")],
            [
              "the fields around it changed places",
              lists("abc", "xyz", "pq", field("v"), field("u")),
            ],
          ])("is still a change where %s", async (_, theirs) => {
            await start(lists("abc", "xyz", "pq", field("u"), field("v")));
            sort("bca");
            keepOrder();

            await redraw(theirs);

            expect(order()).toBe("bca");
            expect(asks()).toBe(true);
            sort("abc");
            expect(asks()).toBe(false);
          });

          it("is saved for the one list whose order the server renders", async () => {
            await start(lists("abc"));
            sort("bca");
            sort("yxz", "second");
            keepOrder();
            keepOrder("second");

            await redraw(lists("bca"));

            expect([order(), order("second")]).toEqual(["bca", "yxz"]);
            expect(asks()).toBe(true);
            sort("xyz", "second");
            expect(asks()).toBe(false);
            sort("abc");
            expect(asks()).toBe(true);
          });

          it.each<[string, string]>([
            ["the rest is as it was", lists("abc")],
            ["another list is in a new order", lists("abc", "zxy")],
          ])("is no change where a component has kept it all along and %s", async (_, theirs) => {
            await start(lists("bca"));
            keepOrder();
            keep("title");
            type("title", "Mine");

            await redraw(theirs);

            expect(order()).toBe("bca");
            expect(asks()).toBe(true);
            type("title", "Plan");
            expect(asks()).toBe(false);
          });
        },
      );

      describe.each(WAYS)(
        "of rows with more than one field, as the server renders the %s",
        (_, redraw) => {
          /** A row for each name of `names`, with a field for each letter of it. */
          const nested = (...names: string[]) =>
            fields(
              "Plan",
              `<div id="rows">${names
                .map((name) => `<div id="row-${name[0]}">${rows(name.slice(1))}</div>`)
                .join("")}</div>`,
            );

          it("is still a change where the server changes the order in one", async () => {
            await start(nested("apq", "bxy", "cz"));
            sort("bca");
            keepOrder();

            await redraw(nested("aqp", "bxy", "cz"));

            expect(order()).toBe("bca");
            expect(order("row-a")).toBe("qp");
            expect(asks()).toBe(true);
            sort("abc");
            expect(asks()).toBe(false);
          });
        },
      );

      const id = (n: string) => `id="field-${n}" data-turbo-permanent`;
      it.each([
        ["the server's is the older one", id, "abc", true],
        ["the server renders it too", id, "bca", false],
        ["they have no `id`", () => "data-turbo-permanent", "bca", true],
      ])("with fields the morph leaves out, where %s", async (_, attributes, theirs, unsaved) => {
        await start(page("abc", attributes));
        sort("bca");
        keepOrder();

        await morph(page(theirs, attributes), identifier);

        expect(order()).toBe("bca");
        expect(asks()).toBe(unsaved);
      });

      describe.each<[string, (name: string) => string]>([
        ["with an `id`", id],
        ["without one", () => "data-turbo-permanent"],
      ])(
        "starts from the order the server gives fields the morph leaves out, %s",
        (_, attributes) => {
          it.each(
            WAYS.flatMap(([way, redraw]) =>
              ["Mine", "Plan"].map((title) => [way, title, redraw] as const),
            ),
          )("in the %s, while the title says %s", async (_, title, redraw) => {
            await start(page("abc", attributes));
            keep("title");
            type("title", title);

            await redraw(page("cab", attributes));
            type("title", "Mine");
            type("title", "Plan");

            expect(order()).toBe("cab");
            expect(asks()).toBe(false);
            sort("abc");
            expect(asks()).toBe(true);
          });
        },
      );

      describe("where a copy with its `id` has taken the place of each field", () => {
        const copyFields = async () => {
          for (const field of byId("rows").querySelectorAll("input")) {
            field.replaceWith(field.cloneNode(true));
          }
          await tick();
        };

        it("starts from the order the server gives the copies", async () => {
          await start(page("abc", id));
          type("title", "Mine");
          await copyFields();

          await morph(page("cab", id), identifier);
          type("title", "Plan");

          expect(order()).toBe("cab");
          expect(asks()).toBe(false);
          sort("abc");
          expect(asks()).toBe(true);
        });

        it("still tells the rows the user took out, where the fields have no `id`", async () => {
          await start(page("ab"));
          byId("rows").innerHTML = rows("b");
          keep("rows");
          type("title", "Plan");
          expect(asks()).toBe(true);

          await morph(page("ab"), identifier);

          expect(order()).toBe("b");
          expect(asks()).toBe(true);
        });

        it("still tells a row the user added, where its field has the `id` of another", async () => {
          await start(page("a", (n) => `id="field-${n}"`));
          const copy = byId("field-a").cloneNode(true) as Element;
          copy.toggleAttribute("data-turbo-permanent", true);
          byId("host").append(copy);
          type("title", "Plan");
          expect(asks()).toBe(true);

          await morph(
            page("ab", (n) => `id="field-${n}"`),
            identifier,
          );

          expect(copy.isConnected).toBe(true);
          expect(asks()).toBe(true);
        });

        it("still tells an edit from what was saved", async () => {
          await start(page("abc", id));
          type("field-a", "Mine");
          await copyFields();

          await morph(page("cab", id), identifier);

          expect(order()).toBe("cab");
          expect(asks()).toBe(true);
          type("field-a", "a");
          expect(asks()).toBe(false);
        });
      });

      it("is no change where a component gives it to a list the morph does not reach", async () => {
        await startAround("abc");
        const form = byId("host");
        const part = document.createElement("section");
        part.innerHTML = '<div id="part"></div>';
        form.replaceWith(part);
        byId("part").append(form);
        await tick();
        type("title", "Mine");
        keep("title");
        byId("part").addEventListener("turbo:before-frame-morph", () =>
          queueMicrotask(() => arrange(byId("rows"), "cba")),
        );

        await reload("part", fields());

        expect(order()).toBe("cba");
        expect(asks()).toBe(true);
        type("title", "Plan");
        expect(asks()).toBe(false);
      });

      it("starts from the order the server gives such fields outside the form too", async () => {
        const attributes = () => "data-turbo-permanent";
        await startAround("abc", attributes);
        type("title", "Mine");

        await morph(around("cab", attributes), identifier);
        type("title", "Plan");

        expect(order()).toBe("cab");
        expect(asks()).toBe(false);
        arrange(byId("rows"), "abc");
        type("title", "Plan");
        expect(asks()).toBe(true);
      });

      it.each<[string, (name: string) => string]>([
        ["with an `id`", id],
        ["without one", () => "data-turbo-permanent"],
      ])(
        "is still a change of fields the morph leaves out, where the form was not told, %s",
        async (_, attributes) => {
          await start(page("abc", attributes));
          arrange(byId("rows"), "bca");
          await tick();
          keepOrder();

          await morph(page("abc", attributes), identifier);
          type("title", "Plan");

          expect(order()).toBe("bca");
          expect(asks()).toBe(true);
        },
      );

      it.each(
        WAYS.flatMap(([way, redraw]) =>
          ["Mine", "Plan"].map((title) => [way, title, redraw] as const),
        ),
      )(
        "starts from the server's order of such a list outside the form, told by `id`: %s, the title says %s",
        async (_, title, redraw) => {
          await startAround("abc", id);
          type("title", title);

          await redraw(around("cab", id));
          type("title", "Mine");
          type("title", "Plan");

          expect(order()).toBe("cab");
          expect(asks()).toBe(false);
          arrange(byId("rows"), "abc");
          type("title", "Plan");
          expect(asks()).toBe(true);
        },
      );

      it.each(WAYS)(
        "is still a change in such a list outside the form, where the form was not told: %s",
        async (_, redraw) => {
          await startAround("abc", id);
          arrange(byId("rows"), "bca");
          keepOrder();

          await redraw(around("abc", id));
          type("title", "Plan");

          expect(order()).toBe("bca");
          expect(asks()).toBe(true);
        },
      );

      it("starts from the server's order where the morph moves a row ahead of the one in focus", async () => {
        const attributes = () => "data-turbo-permanent";
        await start(page("abcd", attributes));
        type("title", "Mine");
        byId("row-a").querySelector("input")?.focus();
        const next = document.createElement("div");
        next.innerHTML = rows("dabc", attributes);

        morphContent(byId("rows"), next);
        await tick();
        type("title", "Plan");

        expect(order()).toBe("dabc");
        expect(asks()).toBe(false);
        sort("abcd");
        expect(asks()).toBe(true);
      });

      it("is still a change where one row is kept without an `id`, and the server moves another field ahead", async () => {
        const aside = '<p id="ahead"><input id="aside" name="aside" value="Aside"></p>';
        const list = `<div id="rows">${rows("ab", (n) => (n === "b" ? "data-turbo-permanent" : ""))}</div>`;
        await start(fields("Plan", list + aside));
        sort("ba");
        keepOrder();

        await morph(fields("Plan", aside + list), identifier);

        expect(byId("rows").previousElementSibling).toBe(byId("ahead"));
        expect(order()).toBe("ba");
        expect(asks()).toBe(true);
      });

      it("ends at the older order of the rows, where the server has changed the order in one alone", async () => {
        const inside = (names: string) =>
          [...names].map((n) => `<b id="in-${n}"><input name="in[]" value="${n}"></b>`).join("");
        await start(
          fields("Plan", `<div id="rows"><p id="row-a">${inside("pq")}</p>${rows("b")}</div>`),
        );
        sort("ba");
        const next = document.createElement("p");
        next.innerHTML = inside("qp");

        morphContent(byId("row-a"), next);
        await tick();

        expect(asks()).toBe(true);
        sort("ab");
        expect(asks()).toBe(false);
      });

      describe("told only after the page has morphed something in the same task", () => {
        const news = (text: string) => {
          const element = document.createElement("p");
          element.id = "news";
          element.textContent = text;
          return element;
        };
        const withNews = (text: string) =>
          fields("Plan", `<div id="rows">${rows("abc")}${news(text).outerHTML}</div>`);
        const rendered = () => {
          const next = document.createElement("div");
          next.innerHTML = withNews("New");
          return next.querySelector("#rows") as Element;
        };

        it.each<[string, () => void]>([
          ["what is beside the rows", () => morphElement(byId("news"), news("New"))],
          ["the list", () => morphElement(byId("rows"), rendered())],
          ["the content of the list", () => morphContent(byId("rows"), rendered())],
        ])("is still a change: %s", async (_, redraw) => {
          await start(withNews("Old"));
          keepOrderOf("bca");
          keep("title");
          type("title", "Mine");
          arrange(byId("rows"), "bca");
          redraw();
          await tick();
          sort("bca");
          type("title", "Plan");

          expect(order()).toBe("bca");
          expect(asks()).toBe(true);
          sort("abc");
          expect(asks()).toBe(false);
        });

        const redrawRows = (names: string) => {
          for (const id of [...names].map((n) => `row-${n}`)) {
            morphElement(byId(id), rendered().querySelector(`#${id}`) as Element);
          }
        };

        it.each<[string, string, () => void]>([
          ["the row alone", "title", () => redrawRows("a")],
          ["the row alone", "row-c", () => redrawRows("a")],
          ["the row and another", "title", () => redrawRows("ac")],
          ["the row and another", "row-a", () => redrawRows("ac")],
          ["the row and another", "row-b", () => redrawRows("ac")],
          ["the row and another", "save", () => redrawRows("ac")],
          ["the content of the list", "row-c", () => morphContent(byId("rows"), rendered())],
        ])("is still a change of one row: %s, with focus in %s", async (_, focused, redraw) => {
          await start(withNews("Old"));
          keepOrderOf("bac");
          keep("title");
          type("title", "Mine");
          byId("rows").after(Object.assign(document.createElement("button"), { id: "save" }));
          byId("row-b").after(byId("row-a"));
          const element = byId(focused);
          (element.querySelector("input") ?? element).focus();
          redraw();
          await tick();
          sort("bac");
          type("title", "Plan");

          expect(order()).toBe("bac");
          expect(asks()).toBe(true);
          sort("abc");
          expect(asks()).toBe(false);
        });
      });

      describe("of fields that share one `id`", () => {
        const shared = () => 'id="rows_"';
        const pair = (one: string, last: string) =>
          fields(
            "Plan",
            `<div id="one">${rows(one, shared)}</div><div id="rows">${rows(last, shared)}</div>`,
          );

        it("is still a change as the server adds a row to the list ahead", async () => {
          await start(pair("abc", "xy"));
          sort("yx");
          keepOrder();

          await morph(pair("abcn", "xy"), identifier);

          expect([order("one"), order()]).toEqual(["abcn", "yx"]);
          expect(asks()).toBe(true);
        });

        it("is over as the page follows the server, which adds a row ahead", async () => {
          await start(page("abc", shared));
          sort("bac");

          await morph(page("nabc", shared), identifier);

          expect(order()).toBe("nabc");
          expect(asks()).toBe(false);
        });

        it("is over as the page follows the server, where the new row alone shares the `id`", async () => {
          const some = (name: string) => (name === "z" ? "" : shared());
          await start(page("az", some));
          sort("za");

          await morph(page("nza", some), identifier);

          expect(order()).toBe("nza");
          expect(asks()).toBe(false);
        });

        it("ends at the older order, with a list ahead in a new one", async () => {
          const kept = () => `${shared()} data-turbo-permanent`;
          const around = (one: string, last: string) =>
            fields(
              "Plan",
              `${rows("m", kept)}<input id="step" name="step" value="Step">
              <div id="one">${rows(one, kept)}</div><div id="rows">${rows(last, kept)}</div>`,
            );
          await start(around("ab", "xy"));
          sort("yx");
          keepOrder();

          await morph(around("ba", "xy"), identifier);

          expect([order("one"), order()]).toEqual(["ba", "yx"]);
          expect(asks()).toBe(true);
          sort("xy");
          expect(asks()).toBe(false);
        });

        it("is still a change where a copy takes the place of the one field that is kept", async () => {
          const some = (name: string) =>
            name === "a" ? `${shared()} data-turbo-permanent` : shared();
          await start(page("abc", some));
          sort("bac");
          keepOrder();
          const field = byId("row-a").querySelector("input") as Element;
          field.replaceWith(field.cloneNode(true));
          await tick();

          await morph(page("abc", some), identifier);

          expect(order()).toBe("bac");
          expect(asks()).toBe(true);
          sort("abc");
          expect(asks()).toBe(false);
        });

        it.each<[string, (name: string) => string, string, string, string]>([
          ["one, whose field has no `id`", () => "", "a", "Mine", "bac"],
          ["two, whose fields share the `id`", shared, "ab", "Mine", "acb"],
          [
            "two, whose fields hold the same",
            (name) => (name === "a" ? 'id="field-a"' : ""),
            "ab",
            "b",
            "acb",
          ],
        ])(
          "is still a change where copies take the place of the rows that are kept: %s",
          async (_, own, kept, text, names) => {
            const ids = [...kept].map((name) => `row-${name}`);
            const list = ids.reduce(
              (html, id) => html.replace(`id="${id}"`, "$& data-turbo-permanent"),
              page("abc", own),
            );
            const field = () => byId("row-a").querySelector("input") as HTMLInputElement;
            await start(list);
            field().value = text;
            sort(names);
            keepOrder();
            for (const id of ids) byId(id).replaceWith(byId(id).cloneNode(true));
            await tick();

            await morph(list, identifier);

            expect([order(), field().value, asks()]).toEqual([names, text, true]);
            field().value = "a";
            sort(names);
            expect(asks()).toBe(true);
            sort("abc");
            expect(asks()).toBe(false);
          },
        );

        it("is still a change where a new field has no `id`, as the one field that is kept", async () => {
          const some = (name: string) =>
            ({ n: "", z: "data-turbo-permanent" })[name] ?? `id="field-${name}"`;
          await start(page("abz", some));
          sort("zab");
          keepOrder();

          await morph(page("nabz", some), identifier);

          expect(order()).toBe("nzab");
          expect(asks()).toBe(true);
        });

        it("still tells the rows that are gone as the page writes the others anew", async () => {
          await start(page("abc", shared));
          type("title", "Mine");
          byId("rows").innerHTML = rows("c", shared);
          await tick();
          keep("rows");
          keep("title");

          await morph(page("abc", shared), identifier);
          type("title", "Plan");

          expect(order()).toBe("c");
          expect(asks()).toBe(true);
        });
      });

      it("is still a change once a submission of the older order ends", async () => {
        await start(page("abc"));
        const submission = (type: string, detail?: object) =>
          byId("host").dispatchEvent(new CustomEvent(`turbo:submit-${type}`, { detail }));
        submission("start");
        sort("bca");
        keepOrder();
        await morph(page("abc"), identifier);

        submission("end", { success: true });

        expect(asks()).toBe(true);
        sort("abc");
        expect(asks()).toBe(false);
      });
    });

    it("notices an edit after a morph beside the form", async () => {
      await start(`${fields()}<p id="news">Old</p>`);
      const news = document.createElement("p");
      news.id = "news";
      morphElement(byId("news"), news);
      await tick();

      type("title", "Mine");

      expect(asks()).toBe(true);
    });

    describe.each([0, 1, 2, 3, 4, 5])("%i passes into a morph", (passes) => {
      const morphNow = (title: string) => {
        const page = document.createElement("main");
        page.id = "page";
        page.innerHTML = fields(title).replace("HOST", `data-controller="${identifier}"`);
        morphElement(byId("page"), page);
      };
      const startMorph = async () => {
        await start(fields());
        type("title", "Mine");
        events.length = 0;
        morphNow("Other");
        for (let pass = 0; pass < passes; pass += 1) await Promise.resolve();
      };

      it("says nothing more once it is unloaded, and starts over after that", async () => {
        await startMorph();
        application.unload(identifier);
        events.length = 0;
        await tick();
        expect(events).toEqual([]);

        application.register(identifier, DirtyFormController);
        await tick();
        expect(asks()).toBe(false);
        type("title", "Mine too");
        expect(events).toEqual(["dirty true"]);
      });

      it("notices an edit after the form was off the page", async () => {
        await startMorph();
        const host = byId("host");
        host.remove();
        await tick();
        byId("page").append(host);
        await tick();
        events.length = 0;

        type("title", "Mine too");

        expect(events).toEqual(["dirty true"]);
      });

      it("goes on with the next morph", async () => {
        await startMorph();
        morphNow("Next");
        await tick();
        expect(events).toEqual(["dirty false"]);

        type("title", "Mine too");
        expect(events).toEqual(["dirty false", "dirty true"]);
        type("title", "Next");
        expect(asks()).toBe(false);
      });
    });

    it("is clean once the edited field goes with its container", async () => {
      const boxed = (box: string, title = "Plan") =>
        fields(title)
          .replace(/<input id="title"[^>]*>/, (field) => `<p id="${box}">${field}</p>`)
          .replace('id="title"', `id="${box}-title"`);
      await start(boxed("one"));
      type("one-title", "Mine");
      await tick();
      expect(read("host", "data-dirty")).toEqual(["true"]);

      await morph(boxed("two", "Other"), identifier);
      expect(read("host", "data-dirty")).toEqual([null]);

      type("note", "Note too");
      expect(asks()).toBe(true);
      type("note", "Note");
      expect(asks()).toBe(false);
    });

    it("is clean once the edit that outlasted a morph is undone", async () => {
      const page = (note: string, more = "") =>
        fields("Plan", more).replace('value="Note"', `value="${note}"`);
      await start(page("Note", '<input id="gone" name="gone" value="Gone">'));
      keep("title");
      type("title", "Mine");

      await morph(page("Theirs", '<input id="more" name="more" value="More">'), identifier);
      expect(asks()).toBe(true);
      type("title", "Plan");

      expect(read("host", "data-dirty")).toEqual([null]);
      expect(asks()).toBe(false);
    });

    describe.each<[string, (write: () => void) => void]>([
      ["as the field is redrawn", (write) => write()],
      ["in the pass after the morph", queueMicrotask],
      ["in a pass that one asks for", (write) => queueMicrotask(() => queueMicrotask(write))],
    ])("with a component that writes its hidden field %s", (_, when) => {
      const page = (value = "0", title = "Plan") =>
        fields(title, `<input id="stars" type="hidden" name="stars" value="${value}">`);
      /** Has the field's own component write `value` whenever the field was redrawn. */
      const rewrite = (value: string) =>
        byId("stars").addEventListener("turbo:morph-element", () =>
          when(() => {
            (byId("stars") as HTMLInputElement).value = value;
          }),
        );

      it("holds the edit the component puts back", async () => {
        await start(page());
        rewrite("4");
        type("stars", "4");
        events.length = 0;

        for (const _ of [1, 2]) await morph(page("1"), identifier);

        expect(events).toEqual([]);
        expect(asks()).toBe(true);
        type("stars", "1");
        expect(asks()).toBe(false);
      });

      it("takes what the component makes of the server's value for saved", async () => {
        await start(page("07"));
        rewrite("7");
        type("title", "Mine");
        events.length = 0;

        await morph(page("07"), identifier);

        expect(events).toEqual(["dirty false"]);
        type("title", "Again");
        type("title", "Plan");
        expect(asks()).toBe(false);
      });

      it("does not take the component's report of it for an edit", async () => {
        await start(page("07"));
        byId("stars").addEventListener("turbo:morph-element", () => when(() => type("stars", "7")));

        await morph(page("08"), identifier);

        expect(events).toEqual([]);
        expect(asks()).toBe(false);
      });
    });

    it("does not take the server's fields for edits made while the form was sent", async () => {
      await start(fields());
      type("title", "Mine");
      const formSubmission = {};
      const lifecycle = (name: string, detail: object) =>
        byId("host").dispatchEvent(new CustomEvent(`turbo:submit-${name}`, { detail }));
      lifecycle("start", { formSubmission });

      await morph(fields(), identifier);
      lifecycle("end", { formSubmission, success: true });

      expect(read("host", "data-dirty")).toEqual([null]);
      expect(asks()).toBe(false);
    });

    it("gives the author's attribute back once its identifier is gone", async () => {
      await start(fields());
      type("title", "Mine");

      byId("host").removeAttribute("data-controller");
      await tick();

      expect(read("host", "data-dirty")).toEqual([null]);
    });
  });

  describe("portal", () => {
    const identifier = "stimeo--portal";
    const start = async (page = portal("content")) => {
      await mount(page, identifier, PortalController);
      byId("ok").focus();
    };

    it.each([
      [
        "a destination that is not there",
        portal("content"),
        portal("content", "#gone"),
        identifier,
      ],
      [
        "no portal, though it would have dropped the content",
        portal("content").replace("HOST", `HOST data-${identifier}-restore-value="false"`),
        portal("content"),
        "",
      ],
    ])("leaves the content where the server renders it with %s", async (_, page, next, names) => {
      await start(page);

      await morph(next, names);

      expect(byId("host").innerHTML).toBe(
        '<i></i><div id="content" data-stimeo--portal-target="content">' +
          '<button id="ok" type="button">OK</button></div><b></b>',
      );
    });

    it("lets its content go where the server renders a comment instead", async () => {
      await start();
      byId("ok").blur();

      await morph(
        portal("content").replace(/<div id="content".*?<\/div>/s, "<!-- none -->"),
        identifier,
      );

      expect(byId("host").innerHTML).toBe("<i></i><!-- none --><b></b>");
      expect(document.getElementById("content")).toBeNull();
    });

    /** Reloads the frame that `id` stands for by morph, as Turbo does: it announces the frame alone. */
    const reload = async (id: string, content: string) => {
      const next = document.createElement("div");
      next.innerHTML = content.replace("HOST", `data-controller="${identifier}"`);
      byId(id).dispatchEvent(new CustomEvent("turbo:before-frame-morph", { bubbles: true }));
      morphContent(byId(id), next);
      await tick();
    };
    /** What the server renders inside the home of a portal. */
    const inside = (page: string) =>
      /<div id="home">(.*)<\/div><div id="there">/s.exec(page)?.[1] ?? "";
    const renders = [
      ["the page", (page: string, names = identifier) => morph(page, names)],
      ["the frame right around it", (page: string) => reload("home", inside(page))],
      [
        "the element around it",
        async (page: string) => {
          const next = document.createElement("div");
          next.innerHTML = `<div id="home">${inside(page)}</div>`.replace(
            "HOST",
            `data-controller="${identifier}"`,
          );
          morphElement(byId("home"), next.firstElementChild as Element);
          await tick();
        },
      ],
    ] as const;

    describe.each([
      ["its content", "content", "content"],
      ["its own element", "element", "host"],
    ] as const)("that sent %s to the body", (_, form, id) => {
      it.each(renders)("keeps it there where %s is rendered again", async (_, render) => {
        await start(portal(form, "body"));
        const node = byId(id);
        const events: string[] = [];
        for (const name of PortalController.events) {
          byId("host").addEventListener(`${identifier}:${name}`, () => events.push(name));
        }

        for (const _ of [1, 2]) await render(portal(form, "body"));

        expect(document.querySelectorAll(`#${id}`)).toHaveLength(1);
        expect([byId(id), node.parentElement]).toEqual([node, document.body]);
        expect(node.getAttribute("data-portaled")).toBe("true");
        expect(document.activeElement).toBe(byId("ok"));
        expect(events).toEqual([]);
      });

      it.each(renders)("lets it go once %s has none", async (_, render) => {
        await start(portal(form, "body"));
        const events: string[] = [];
        for (const name of PortalController.events) {
          byId("host").addEventListener(`${identifier}:${name}`, () => events.push(name));
        }

        await render('<div id="home"></div><div id="there"></div>');

        expect(document.getElementById("ok")).toBeNull();
        expect(events).toEqual(["unmount"]);
      });
    });

    // Turbo's changes beside such a part are none that Stimulus hears of, so the pass of the
    // morph runs before the teardown.
    it("puts dropped content nowhere, for an application of a part of the page", async () => {
      const note = '<u id="note"></u>';
      await start(
        portal("content", "body")
          .replace('<div id="host"', '<section><div id="host"')
          .replace("<b></b></div>", `<b></b></div>${note}</section><h2 id="next"></h2>`),
      );
      disconnectAndStopApplication(application);
      application = Application.start(byId("page"));
      application.register(identifier, PortalController);
      await tick();
      const content = byId("content");
      expect(content.parentElement).toBe(document.body);
      const added: Node[] = [];
      const observer = new MutationObserver((records) => {
        added.push(...records.flatMap((record) => [...record.addedNodes]));
      });
      observer.observe(document.body, { childList: true });

      const home = document.createElement("div");
      home.id = "home";
      home.innerHTML = `<h2 id="next"></h2>${note}`;
      morphElement(byId("home"), home);
      await tick();
      observer.disconnect();

      expect(content.isConnected).toBe(false);
      expect(added).not.toContain(content);
    });

    it.each([
      ["no portal, at the body", "body", portal("element", "body"), ""],
      ["no portal, at an element", "#there", portal("element"), ""],
      ["no destination, at the body", "body", portal("element", "#gone"), identifier],
      ["no destination, at an element", "#there", portal("element", "#gone"), identifier],
    ])("leaves its own element where the server renders it with %s", async (_, to, next, names) => {
      await start(portal("element", to));

      await morph(next, names);

      expect(byId("host").parentElement?.id).toBe("home");
      expect(byId("host").hasAttribute("data-portaled")).toBe(false);
    });

    it("does not move the content while the frame it was sent to reloads", async () => {
      await start();
      const moves: MutationRecord[] = [];
      const observer = new MutationObserver((records) => moves.push(...records));
      observer.observe(byId("home"), { childList: true, subtree: true });

      await reload("there", "");

      expect(portaled()).toEqual(["true", "there"]);
      expect(moves).toEqual([]);
      observer.disconnect();
    });

    it.each([
      ["the destination", morphElement],
      ["the inside of the destination", morphContent],
    ])("keeps the content where only %s is rendered again", async (_, render) => {
      await start();
      const content = byId("content");
      const there = document.createElement("div");
      there.id = "there";

      render(byId("there"), there);
      await tick();
      expect(content.parentElement?.id).toBe("there");
      byId("host").setAttribute("data-controller", "");
      await tick();

      expect(content.parentElement?.id).toBe("host");
    });

    it.each([
      ["its destination", "content", ""],
      ["its destination", "element", ""],
      ["what holds its destination", "content", '<section id="around">$</section>'],
      ["what holds its destination", "element", '<section id="around">$</section>'],
    ] as const)("comes home as a frame takes %s away: %s", async (_, form, around) => {
      const there = '<div id="there"></div>';
      const frame = `<div id="frame">${around.replace("$", there) || there}</div>`;
      await start(portal(form).replace(there, frame));
      expect(portaled()).toEqual(["true", "there"]);
      const unmounted = vi.fn();
      byId("host").addEventListener(`${identifier}:unmount`, unmounted);

      await reload("frame", "<p>Nothing here</p>");

      expect(portaled()).toEqual([null, form === "content" ? "host" : "home"]);
      expect(document.activeElement).toBe(byId("ok"));
      expect(unmounted).toHaveBeenCalledOnce();
    });

    it("goes with its destination once the page has emptied its home", async () => {
      const there = '<div id="there"></div>';
      await start(portal("content").replace(there, `<div id="frame"><p>${there}</p></div>`));
      byId("host").replaceChildren();
      const unmounted = vi.fn();
      byId("host").addEventListener(`${identifier}:unmount`, unmounted);

      await reload("frame", "");

      expect(document.getElementById("content")).toBeNull();
      expect(unmounted).toHaveBeenCalledOnce();
    });

    it("comes back to its destination when what the page put around it there goes", async () => {
      await start();
      const around = document.createElement("section");
      byId("there").append(around);
      around.append(byId("content"));
      byId("ok").focus();

      await reload("there", "");

      expect(portaled()).toEqual(["true", "there"]);
      expect(document.activeElement).toBe(byId("ok"));
    });

    // Turbo has noted what holds the ids it needs later while the node was at its destination.
    describe.each([
      ["content", 'id="host"', "#there"],
      ["content", "", "#there"],
      ["content", "", "body"],
      ["element", 'id="host"', "#there"],
      ["element", 'id="host"', "body"],
    ] as const)("whose home without an id the server drops: %s, %s, in %s", (form, own, to) => {
      const plain = (page: string) => page.replace('id="home"', "").replace('id="host"', own);
      const page = (first: string, second: string) =>
        plain(`<div id="one">${first}</div><div id="two">${second}</div><p id="end"></p>`);
      const all = portal(form, to);

      it.each([
        ["after it", page(all, ""), page("", all)],
        ["before it", page("", all), page(all, "")],
      ])("goes where the server renders it %s", async (_, page, after) => {
        await start(page);
        const before = byId("ok").parentElement;

        for (const _ of [1, 2]) await morph(after, identifier);

        expect(document.querySelectorAll("[id=ok]")).toHaveLength(1);
        const node = byId("ok").parentElement as HTMLElement;
        // Turbo moves only what is in the part of the page that it renders.
        if (to !== "body") expect(node).toBe(before);
        expect(node.getAttribute("data-portaled")).toBe("true");
        expect(node.parentElement).toBe(query(to));
        expect(byId("end").previousElementSibling?.id).toBe("two");
      });

      it("goes with it where the server renders none", async () => {
        const there = '<div id="there"></div>';
        const unmounted = vi.fn();
        await start(page(all.replace(there, ""), there));
        document.addEventListener(`${identifier}:unmount`, unmounted);
        const node = byId("ok").parentElement;

        await morph(page("", there), identifier);
        document.removeEventListener(`${identifier}:unmount`, unmounted);

        expect(document.getElementById("ok")).toBeNull();
        expect(node?.hasAttribute("data-portaled")).toBe(false);
      });
    });

    describe("whose content goes with its wrapper as other content comes", () => {
      const page = (tag: string, id: string) =>
        portal("content")
          .replace('<div id="content"', `<${tag}><div id="${id}"`)
          .replace("</div><b>", `</div></${tag}><b>`);

      it("sends that one", async () => {
        await start(page("section", "content"));
        const events: string[] = [];
        for (const name of PortalController.events) {
          byId("host").addEventListener(`${identifier}:${name}`, () => events.push(name));
        }

        await morph(page("article", "fresh"), identifier);

        expect(document.getElementById("content")).toBeNull();
        expect(byId("fresh").parentElement?.id).toBe("there");
        expect(events).toEqual(["unmount", "mount"]);
      });

      it("leaves that one where a listener ends the portal", async () => {
        await start(page("section", "content"));
        byId("host").addEventListener(`${identifier}:unmount`, () => {
          application.unload(identifier);
        });

        await morph(page("article", "fresh"), identifier);

        expect(byId("fresh").parentElement?.localName).toBe("article");
      });
    });

    describe.each(["#there", "body"])(
      "whose content the server renders elsewhere, from %s",
      (to) => {
        const host = (id: string, inside: string) =>
          `<div id="${id}" data-controller="${identifier}" data-${identifier}-to-value="${to}">${inside}</div>`;
        const other = `<div id="other" data-${identifier}-target="content"></div>`;
        const content = `<div id="content" data-${identifier}-target="content"><button id="ok"></button></div>`;
        const there = '<div id="there"></div>';
        const log = () => {
          const seen: string[] = [];
          for (const id of ["one", "two"]) {
            for (const name of PortalController.events) {
              byId(id).addEventListener(`${identifier}:${name}`, () => seen.push(`${id} ${name}`));
            }
          }
          return seen;
        };

        it.each([
          ["after it", ["one", "two"]],
          ["before it", ["two", "one"]],
        ])("leaves it to the other portal, which is %s", async (_, order) => {
          const page = (holder: string) =>
            order.map((id) => host(id, id === holder ? content : other)).join("") + there;
          await start(page("one"));
          const [before, events] = [byId("content"), log()];

          for (const _ of [1, 2]) await morph(page("two"), "");

          const node = byId("content");
          if (to !== "body") expect(node).toBe(before);
          expect(node.parentElement).toBe(query(to));
          expect(node.getAttribute("data-portaled")).toBe("true");
          expect([...events].sort()).toEqual([
            "one mount",
            "one unmount",
            "two mount",
            "two unmount",
          ]);

          byId("two").removeAttribute("data-controller");
          await tick();
          expect(node.parentElement?.id).toBe("two");
          expect(node.hasAttribute("data-portaled")).toBe(false);
          expect(byId("other").parentElement).toBe(query(to));
        });

        it.each([
          ["after it", (portals: string, plain: string) => portals + plain],
          ["before it", (portals: string, plain: string) => plain + portals],
        ])("leaves it where no portal is: %s", async (_, join) => {
          const page = (own: string, plain: string) =>
            join(host("one", own) + host("two", other), `<aside id="aside">${plain}</aside>`) +
            there;
          await start(page(content, ""));
          const [before, events] = [byId("content"), log()];

          for (const _ of [1, 2]) await morph(page("", content), "");

          const node = byId("content");
          if (to !== "body") expect(node).toBe(before);
          expect(node.parentElement?.id).toBe("aside");
          expect(node.hasAttribute("data-portaled")).toBe(false);
          expect(events).toEqual(["one unmount"]);
        });
      },
    );

    // Turbo asks about no element that holds an id it needs later, and drops what stays of it.
    describe.each(["content", "element"] as const)("Turbo drops without asking: its %s", (form) => {
      const there = '<div id="there"></div>';
      const id = form === "content" ? "content" : "host";
      const homes = form === "content" ? "host" : "home";
      const startIn = (frame: string) =>
        start(portal(form).replace(there, `<div id="frame">${frame}</div>`));

      it.each([
        ["to its destination", there, "there"],
        ["home, without one", "", homes],
      ])("comes back %s, less what the server took out of it", async (_, kept, place) => {
        await startIn(`<section id="around">${there}</section>`);
        const node = byId(id);
        node.append(document.createElement("hr"));

        await reload("frame", `<section id="around">${kept}<button id="ok">OK</button></section>`);

        expect([node.parentElement?.id, node.innerHTML]).toEqual([place, "<hr>"]);
        expect(byId("ok").parentElement?.id).toBe("around");
      });

      it.each([
        ["to its next destination", there, "there"],
        ["home, without one", "", homes],
      ])("comes back %s, when what held its destination goes", async (_, kept, place) => {
        await startIn(`<section>${there}<u id="note"></u></section><h2 id="next"></h2>`);
        const node = byId(id);

        await reload("frame", `<h2 id="next"></h2>${kept}<u id="note"></u>`);

        expect([node.isConnected, node.parentElement?.id]).toEqual([true, place]);
        expect(document.activeElement).toBe(byId("ok"));
      });

      it("keeps focus where the server renders its home behind another destination", async () => {
        const home = portal(form).replace(there, "");
        await start(`<section>${there}</section>${home}`);

        await morph(`<p>News</p><aside>${there}</aside>${home}`, identifier);

        expect(portaled()).toEqual(["true", "there"]);
        expect(document.activeElement).toBe(byId("ok"));
      });

      it("takes no part in the focus of the page around it", async () => {
        const outside = '<button id="outside">Other</button>';
        await start(`${portal(form)}${outside}`);
        byId("outside").focus();
        const focus = vi.spyOn(byId("outside"), "focus");

        await morph(`<p>${outside}</p>${portal(form)}`, identifier);

        // The page gives it back to what the morph moves, once.
        expect(document.activeElement).toBe(byId("outside"));
        expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
      });
    });

    it.each(["content", "element"] as const)(
      "leaves focus off where the page takes it off as the morph renders: its %s",
      async (form) => {
        await start(portal(form));
        document.addEventListener("turbo:morph-element", () => byId("ok").blur(), { once: true });

        await morph(portal(form), identifier);

        expect(portaled()).toEqual(["true", "there"]);
        expect(document.activeElement).toBe(document.body);
      },
    );

    describe("whose home is inert", () => {
      const inert = (html: string) => html.replace('id="home"', "$& inert");

      beforeEach(() => {
        const { focus } = HTMLElement.prototype;
        // An engine focuses nothing in an `inert` part of the page.
        vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
          this: HTMLElement,
          options,
        ) {
          if (!this.closest("[inert]")) focus.call(this, options);
        });
      });

      it("leaves the user on the control they were on in a dialog open in its content", async () => {
        const body = inert(portal("content", "body"))
          .replace('id="content"', '$& data-controller="stimeo--dialog"')
          .replace(
            /<button.*?<\/button>/,
            `<div id="dialog" data-stimeo--dialog-target="dialog" role="dialog" aria-modal="true"
               aria-label="Card"><button id="first" type="button">Close</button>$&</div>`,
          );
        await mount(body, identifier, PortalController);
        application.register("stimeo--dialog", DialogController);
        await tick();
        const dialog = application.getControllerForElementAndIdentifier(
          byId("content"),
          "stimeo--dialog",
        );
        (dialog as DialogController).open();
        byId("ok").focus();

        await morph(`<p>News</p>${body}`, identifier);

        expect(byId("content").parentElement).toBe(document.body);
        expect(byId("dialog").hidden).toBe(false);
        expect(document.activeElement).toBe(byId("ok"));
        // The page stays where the user has it.
        expect(vi.mocked(HTMLElement.prototype.focus).mock.lastCall).toEqual([
          { preventScroll: true },
        ]);
      });

      it.each(["content", "element"] as const)(
        "leaves focus where the page moves it as the morph renders: its %s",
        async (form) => {
          const body = `${inert(portal(form))}<button id="undo" type="button">Undo</button>`;
          await start(body);
          const move = () => byId("undo").focus();
          document.addEventListener("turbo:morph-element", move, { once: true });

          await morph(`<p>News</p>${body}`, identifier);

          expect(portaled()).toEqual(["true", "there"]);
          expect(document.activeElement).toBe(byId("undo"));
        },
      );

      it("leaves focus off once the user has left the control, as the page renders again", async () => {
        const body = inert(portal("content"));
        await start(body);
        byId("ok").focus();
        await morph(`<p>News</p>${body}`, identifier);
        expect(document.activeElement).toBe(byId("ok"));
        byId("ok").blur();

        await morph(`<p>More news</p>${body}`, identifier);

        expect(portaled()).toEqual(["true", "there"]);
        expect(document.activeElement).toBe(document.body);
      });
    });

    it("does not put back what the page takes away once a morph is over", async () => {
      await start();
      await morph(portal("content"), identifier);
      const content = byId("content");
      expect(portaled()).toEqual(["true", "there"]);

      content.remove();
      byId("host").setAttribute(`data-${identifier}-position-value`, "prepend");
      await tick();

      expect(content.isConnected).toBe(false);
    });

    it("takes no comment of the server's for the one that marks its place", async () => {
      await start();
      await morph(portal("content").replace("<b></b>", "<!-- Card --><b></b>"), identifier);
      expect(portaled()).toEqual(["true", "there"]);

      byId("host").setAttribute("data-controller", "");
      await tick();

      expect(byId("host").innerHTML).toMatch(/^<i><\/i><div .*<\/div><!-- Card --><b><\/b>$/);
    });

    it("goes with an element the server renders no more", async () => {
      await start();
      const host = byId("host");

      await morph(
        portal("content").replace(/<div id="host".*<\/div>(?=<div id="there")/, "</div>"),
        identifier,
      );

      expect(document.getElementById("content")).toBeNull();
      expect(host.querySelector("#content")).not.toBeNull();
    });
  });

  describe("clipboard", () => {
    const identifier = "stimeo--clipboard";
    const own = 'data-stimeo--clipboard-feedback-duration-value="300"';
    const shows = () => [
      query("[data-controller]").getAttribute("data-state"),
      byId("slot").textContent,
    ];

    it("ends the result on time after a move, in the wording the page has by then", async () => {
      await mount(clipboard(own), identifier, ClipboardController);
      await copy();
      const done = `${own} data-stimeo--clipboard-copied-label-value="Done"`;

      byId("page").prepend(byId("host"));
      await delay(100);
      expect(shows()).toEqual(["copied", "Copied"]);
      byId("page").append(byId("host"));
      await morph(clipboard(done), identifier);
      expect(shows()).toEqual(["copied", "Done"]);
      byId("host").removeAttribute("data-stimeo--clipboard-copied-label-value");
      byId("page").prepend(byId("host"));
      await delay(10);
      expect(shows()).toEqual(["copied", "Copied"]);
      // Past the end of the copy, and short of one counted from a move.
      await delay(200);

      expect(shows()).toEqual(["idle", ""]);
    });

    it("reports a copy that is under way as it moves", async () => {
      await mount(clipboard(), identifier, ClipboardController);
      let settle = () => {};
      vi.spyOn(navigator.clipboard, "writeText").mockReturnValue(
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
      );
      const copied = vi.fn();
      byId("host").addEventListener(`${identifier}:copy`, copied);
      byId("copy").click();

      byId("page").prepend(byId("host"));
      await tick();
      settle();
      await tick();

      expect(shows()).toEqual(["copied", "Copied"]);
      expect(copied).toHaveBeenCalledOnce();
    });

    it("ends the result where the element can stand for another item", async () => {
      await mount(clipboard("", ""), identifier, ClipboardController);
      await copy();
      expect(shows()).toEqual(["copied", "Copied"]);

      await morph(clipboard("", ""), identifier);

      expect(shows()).toEqual(["idle", ""]);
    });
  });

  describe("card the visitor moves", () => {
    const identifier = "stimeo--pointer-drag";
    const start = async (page = card()) => {
      await mount(page, identifier, PointerDragController);
      byId("grip").focus();
    };

    it("shows the place the server renders for an element that can stand for another", async () => {
      await start(card("", ""));
      drag("down", 0, 0);
      drag("move", 20, 10);
      await morph(card("", ""), identifier);
      const own = query<HTMLElement>("[data-controller]").style;
      expect(own.translate).toBe("20px 10px");
      drag("up", 20, 10);

      for (const _ of [1, 2]) await morph(card("", ""), identifier);

      expect(own.translate).toBe("");
    });

    it("stays held by the keyboard, and goes on from there", async () => {
      await start();
      const held = () => [...read("host", "data-grabbed"), ...read("grip", "data-grabbed")];
      typeKey(byId("grip"), " ");
      typeKey(byId("grip"), "ArrowRight");

      const changed = await changedAttributes(byId("page"), () => morph(card(), identifier));
      expect(changed.filter((name) => name !== "style")).toEqual([]);
      expect(held()).toEqual(["true", "true"]);
      typeKey(byId("grip"), "ArrowRight");
      typeKey(byId("grip"), " ");

      expect(held()).toEqual([null, null]);
      expect(property("host", "translate")).toBe("20px 0px");
    });
  });

  describe("strip the visitor scrolls", () => {
    const identifier = "stimeo--overflow-indicator";
    const target = `data-${identifier}-target`;
    const start = async (page = strip()) => {
      await mount(page, identifier, OverflowIndicatorController);
      scrolled(400);
    };
    const room = (element: Element) => [
      element.getAttribute("data-overflow-start"),
      element.getAttribute("data-overflow-end"),
    ];

    it("marks elements the server renders without an id anew", async () => {
      const page = strip("", "", false);
      await start(page);
      const [prev, next] = document.querySelectorAll("button");
      scrolled(0);
      next?.focus();
      scrolled(400);

      for (const _ of [1, 2]) await morph(page, identifier);

      expect(room(query(`[${target}]`))).toEqual(["true", "false"]);
      expect(prev?.disabled).toBe(false);
      expect(next?.getAttribute("aria-disabled")).toBe("true");
      prev?.focus();
      expect(next?.disabled).toBe(true);
    });

    it("leaves a button the server disables to the server", async () => {
      await start();
      await morph(strip("", "disabled"), identifier);
      scrolled(200);
      expect(read("on", "disabled")).toEqual([""]);

      await morph(strip(), identifier);

      expect(read("on", "disabled")).toEqual([null]);
    });

    it.each([
      ["loses its mark", (viewport: Element) => viewport.removeAttribute(target)],
      ["moves out of the component", (viewport: Element) => byId("page").append(viewport)],
      ["leaves the page", (viewport: Element) => viewport.remove()],
      [
        "stands behind another",
        (viewport: Element) => viewport.before(viewport.cloneNode() as Element),
      ],
    ])("gives a viewport that %s its own attributes back", async (_, change) => {
      await start(strip('data-overflow-end="authored"'));
      const viewport = byId("viewport");
      expect(room(viewport)).toEqual(["true", "false"]);

      change(viewport);
      await tick();

      expect(room(viewport)).toEqual([null, "authored"]);
    });

    it("gives a button that pages no more its own state back", async () => {
      await start();
      const next = byId("on");
      expect(read("on", "disabled")).toEqual([""]);

      next.removeAttribute(`data-${identifier}-direction-param`);
      scrolled(400);

      expect(next.hasAttribute("disabled")).toBe(false);
      next.setAttribute("disabled", "");
      scrolled(0);
      expect(next.hasAttribute("disabled")).toBe(true);
    });

    it("reports the room again on a page that comes back, and not after a move", async () => {
      await start();
      document.addEventListener(`${identifier}:change`, report);
      const [host, next] = [byId("host"), byId("on")];
      byId("page").prepend(host);
      await tick();
      expect(events).toEqual([]);

      host.remove();
      await tick();
      expect(next.hasAttribute("disabled")).toBe(true);
      byId("page").append(host);
      await tick();

      expect(events).toEqual([`${identifier}:change`]);
      document.removeEventListener(`${identifier}:change`, report);
    });
  });

  describe("list the visitor sorts", () => {
    const identifier = "stimeo--sortable";
    const byValue = 'data-value="$"';
    /** Moves the first row down one place. */
    const start = async (page = sortable()) => {
      await mount(page, identifier, SortableController);
      sort();
      await tick();
      expect(sorted().slice(0, 3).join("")).toBe("bac");
    };
    const sort = () => {
      const name = sorted()[0] ?? "";
      for (const type of ["start", "move", "end"] as const) carry(type, name, 1);
    };
    /** What happens to the nodes in the list while `run` does its work. */
    const movesDuring = async (run: () => Promise<void>) => {
      const seen: MutationRecord[] = [];
      const observer = new MutationObserver((records) => seen.push(...records));
      observer.observe(byId("list"), { childList: true });
      await run();
      seen.push(...observer.takeRecords());
      observer.disconnect();
      return seen.length;
    };

    it("moves no node for a page that knows nothing of the move", async () => {
      await start();

      expect(await movesDuring(() => morph(sortable(), identifier))).toBe(0);
    });

    it.each([
      ["whose rows have a data-value", "bac", "abc", byValue, byValue],
      ["whose rows have neither id nor data-value", "abc", "abc", "", ""],
      ["whose rows are other items by now", "abc", "abc", byValue, 'data-value="$2"'],
      ["where two rows are called the same", "abc", "abc", 'data-value="1"', 'data-value="1"'],
      ["with a row more", "abcd", "abcd", undefined, undefined],
      ["with a row less", "bc", "bc", undefined, undefined],
    ])("shows a page %s as %s", async (_, shown, order, known, next) => {
      await start(sortable("abc", known));

      for (const __ of [1, 2]) await morph(sortable(order, next), identifier);

      expect(sorted().join("")).toBe(shown);
    });

    it("lets the server put back an order it has taken over", async () => {
      await start();
      await morph(sortable("bac"), identifier);

      await morph(sortable("abc"), identifier);

      expect(sorted().join("")).toBe("abc");
    });

    it("counts from the order the server took over", async () => {
      await start();
      await morph(sortable("bac"), identifier);
      sort();
      expect(sorted().join("")).toBe("abc");

      await morph(sortable("bac"), identifier);

      expect(sorted().join("")).toBe("abc");
    });

    it("keeps what several moves have led to", async () => {
      await start();
      sort();
      sort();
      expect(sorted().join("")).toBe("bac");
      carry("start", "a");
      carry("move", "a", 1);
      carry("end", "a");

      for (const _ of [1, 2]) await morph(sortable(), identifier);

      expect(sorted().join("")).toBe("bca");
    });

    it("leaves what is in the list beside the rows where the server has it", async () => {
      await start();

      for (const _ of [1, 2]) {
        await morph(sortable("abc", undefined, "<li>Drop here</li>"), identifier);
        expect(sorted().join("")).toBe("bac");
        expect(byId("list").lastElementChild?.textContent).toBe("Drop here");
      }
    });

    /** What the server renders for the list. */
    const list = (order = "abc") => {
      const server = document.createElement("template");
      server.innerHTML = sortable(order);
      return server.content.querySelector("ul") as Element;
    };
    const update = async (order: string) => {
      morphContent(byId("list"), list(order));
      await tick();
    };

    it("gives focus back without a scroll once a stream rendered the content of the list", async () => {
      await start();
      const button = row("a")?.querySelector("button") as HTMLElement;
      button.focus();
      const focus = vi.spyOn(button, "focus");

      await update("abc");

      expect(sorted().join("")).toBe("bac");
      expect(document.activeElement).toBe(button);
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    });

    it.each([
      ["one row", "a"],
      ["the row at the end", "c"],
      ["two rows, one after the other,", "ab"],
    ])("keeps the order where a stream renders %s alone", async (_, names) => {
      await start();
      for (const name of names) {
        const server = document.createElement("template");
        server.innerHTML = list().children["abc".indexOf(name)]?.outerHTML ?? "";
        // A Stream hands over its template's content, for which Turbo makes up a parent.
        morphElement(row(name) as Element, server.content as unknown as Element);
      }
      await tick();
      expect(sorted().join("")).toBe("bac");

      await morph(sortable(), identifier);

      expect(sorted().join("")).toBe("bac");
    });

    it("follows the server once it renders fewer rows as the content of the list", async () => {
      await start();
      await update("a");
      expect(sorted().join("")).toBe("a");

      await update("abc");

      expect(sorted().join("")).toBe("abc");
    });

    it("moves the row the user moved, and no other, after such a page", async () => {
      await start(sortable("abcdef"));
      carry("start", "a");
      for (const dy of [1, 2, 3, 4]) carry("move", "a", dy);
      carry("end", "a");
      expect(sorted().join("")).toBe("bcdefa");
      const moved = new Set<string | undefined>();
      const observer = new MutationObserver((records) => {
        for (const { addedNodes } of records) {
          for (const node of addedNodes) {
            if (node instanceof HTMLLIElement) moved.add(node.textContent?.trim());
          }
        }
      });
      // Turbo has moved rows of its own by the time it is through.
      morphContent(byId("list"), list("abcdef"));
      observer.observe(byId("list"), { childList: true });
      await tick();
      observer.disconnect();

      expect(sorted().join("")).toBe("bcdefa");
      expect([...moved]).toEqual(["a"]);
    });

    it.each<[string, (html: string) => Promise<void>, string?]>([
      ["a page that renders it again", (html: string) => morph(html, identifier)],
      ["a page that renders its content", async () => update([...sorted()].sort().join(""))],
      [
        "a page that renders its content, less a row",
        async () => update([...sorted()].sort().join("").replace("a", "")),
      ],
      [
        "a page that renders its content, less the last two rows",
        async () => update([...sorted()].sort().slice(0, -2).join("")),
        "a",
      ],
      [
        "a move",
        async () => {
          byId("page").append(byId("host"));
          await tick();
        },
      ],
    ])("reads a long list as often as a short one for %s", async (_, act, first = "b") => {
      const reads: number[] = [];
      for (const order of ["abcd", "abcdefghijklmnopqrstuvwxyz"]) {
        await start(sortable(order));
        const read = vi.spyOn(byId("host"), "querySelectorAll");
        await act(sortable(order));
        reads.push(read.mock.calls.length);
        expect(sorted()[0]).toBe(first);
        application.stop();
      }
      expect(reads[1]).toBe(reads[0]);
    });

    it.each(["a", "b"])("keeps focus in the rows it puts back: %s", async (name) => {
      await start();
      const button = row(name)?.querySelector("button");
      button?.focus();

      await update("abc");

      expect(sorted().join("")).toBe("bac");
      expect(document.activeElement).toBe(button);
    });

    it("follows a page that adds an item outside the list", async () => {
      await start();

      const hint = '<li id="hint">Drag a row</li>';
      const other = `<ol id="other"><li id="z" data-${identifier}-target="item">z</li></ol>`;
      await morph(sortable("abc", undefined, hint).replace("</ul>", `</ul>${other}`), identifier);

      expect(sorted().join("")).toBe("abc");
      expect(byId("other").children).toHaveLength(1);
    });

    it("keeps the order where only the content of the list is rendered", async () => {
      await start();
      const button = row("a")?.querySelector("button");
      button?.focus();

      for (const _ of [1, 2]) await update("abc");
      expect(sorted().join("")).toBe("bac");
      expect(document.activeElement).toBe(button);

      await update("cba");
      expect(sorted().join("")).toBe("cba");
    });

    it.each([
      [
        "has replaced the list",
        () => {
          const server = document.createElement("template");
          server.innerHTML = sortable("cab");
          byId("list").replaceWith(server.content.querySelector("ul") as Element);
        },
      ],
      ["has taken a row away", () => row("c")?.remove()],
      ["has put the row back", () => byId("list").prepend(row("a") as Element)],
      [
        "has shown a row more for a while",
        async () => {
          byId("list").append(row("c")?.cloneNode(true) as Element);
          await tick();
          byId("list").lastElementChild?.remove();
        },
      ],
    ])("follows the server again once the page %s", async (_, change) => {
      await start();
      await change();
      await tick();

      for (const __ of [1, 2]) await morph(sortable(), identifier);

      expect(sorted().join("")).toBe("abc");
    });

    it("follows a page that sorts the rows as a row is rendered again", async () => {
      await start();
      const button = row("a")?.querySelector("button") as Element;

      morphElement(button, button.cloneNode(true) as Element);
      byId("list").prepend(row("a") as Element);
      await tick();

      expect(sorted().join("")).toBe("abc");
    });

    it("follows the next page after one that the application has kept out", async () => {
      await start();
      const server = document.createElement("template");
      server.innerHTML = sortable();
      const keepOut = (event: Event) => event.preventDefault();
      document.addEventListener("turbo:before-morph-element", keepOut, { once: true });
      morphElement(byId("list"), server.content.querySelector("ul") as Element);
      await tick();
      expect(sorted().join("")).toBe("bac");

      await morph(sortable("cab"), identifier);

      expect(sorted().join("")).toBe("cab");
    });

    describe("in a container the server renders anew", () => {
      const boxed = (box: string, page = sortable()) =>
        page.replace(/<ul.*<\/ul>/s, (list) => `<section id="${box}">${list}</section>`);

      it("keeps the order of rows that have an id", async () => {
        await start(boxed("one"));

        for (const box of ["two", "three"]) {
          await morph(boxed(box).replace('id="list"', `id="${box}-list"`), identifier);
          const rows = byId(`${box}-list`).querySelectorAll("button");
          expect([...rows].map((row) => row.textContent).join("")).toBe("bac");
        }
      });

      it("lets go of a held row that goes with it", async () => {
        const renamed = (box: string, names: string) =>
          boxed(box, sortable(names)).replace('id="list"', `id="${box}-list"`);
        await mount(boxed("one"), identifier, SortableController);
        carry("start", "a");
        expect(read("host", "data-sortable-dragging")).toEqual(["true"]);

        await morph(renamed("two", "xyz"), identifier);

        expect(read("host", "data-sortable-dragging")).toEqual([null]);
      });
    });

    it("keeps a row held in a list that has no id", async () => {
      const page = sortable("abc", undefined, "", "");
      await mount(page, identifier, SortableController);
      carry("start", "a");

      await morph(page, identifier);

      const host = query("[data-controller]");
      expect(host.getAttribute("data-sortable-dragging")).toBe("true");
      carry("end", "a");
      expect(host.hasAttribute("data-sortable-dragging")).toBe(false);
    });

    it("lets go of a row that is no item any more once the list has moved", async () => {
      await mount(sortable(), identifier, SortableController);
      carry("start", "a");
      byId("page").append(byId("host"));
      row("a")?.removeAttribute(`data-${identifier}-target`);
      await tick();
      expect(read("host", "data-sortable-dragging")).toEqual([null]);

      carry("start", "b");

      expect(read("host", "data-sortable-dragging")).toEqual(["true"]);
    });

    it("starts over on a page that comes back", async () => {
      await mount(sortable(), identifier, SortableController);
      carry("start", "a");
      carry("move", "a", 1);
      const host = byId("host");
      host.remove();
      await tick();
      byId("page").append(host);
      await tick();
      expect(read("host", "data-sortable-dragging")).toEqual([null]);

      await morph(sortable(), identifier);

      expect(sorted().join("")).toBe("abc");
    });
  });

  describe("live stream", () => {
    it("keeps the row of a present person, with the focus inside it", async () => {
      await mount(viewers(), "stimeo--presence", PresenceController);
      for (const [id, name] of [
        ["7", "Alice"],
        ["8", "Bob"],
      ]) {
        says({ id, name })();
      }
      const [alice, bob] = byId("list").children;
      const button = bob?.querySelector("button");
      button?.focus();

      for (const _ of [1, 2]) await morph(viewers(), "stimeo--presence");

      expect([...byId("list").children]).toEqual([alice, bob]);
      expect(document.activeElement).toBe(button);
    });

    it("draws a row anew that went without notice", async () => {
      // Turbo asks about no element that holds an id the server renders elsewhere.
      const people = viewers().replace("<button ", '<button id="chat" ');
      await mount(people, "stimeo--presence", PresenceController);
      says({ id: "7", name: "Alice" })();
      says({ id: "8", name: "Bob" })();
      const [, bob] = byId("list").children;
      bob?.querySelector("button")?.removeAttribute("id");
      const heard = vi.fn();
      for (const name of PresenceController.events) {
        byId("host").addEventListener(`stimeo--presence:${name}`, heard);
      }

      await morph(`${people}<button id="chat">Chat</button>`, "stimeo--presence");

      expect(present().sort()).toEqual(["Alice", "Bob"]);
      expect(byId("list").contains(bob ?? null)).toBe(true);
      expect(heard).not.toHaveBeenCalled();
    });

    it("keeps the rows of its own only", async () => {
      await mount(viewers(), "stimeo--presence", PresenceController);
      says({ id: "7", name: "Alice" })();
      const row = document.createElement("li");
      row.setAttribute("data-presence-id", "9");
      byId("list").append(row, document.createElement("li"));

      await morph(viewers(), "stimeo--presence");

      expect(present()).toEqual(["Alice"]);
    });

    it("shows a row the server adds beside a present person", async () => {
      const page = (...rows: string[]) =>
        viewers().replace("</ul>", `${rows.map((row) => `<li>${row}</li>`).join("")}</ul>`);
      await mount(page("You"), "stimeo--presence", PresenceController);
      says({ id: "7", name: "Alice" })();
      const [, alice] = byId("list").children;

      await morph(page("You", "Host"), "stimeo--presence");

      expect(present().sort()).toEqual(["Alice", "Host", "You"]);
      expect(alice?.getAttribute("data-presence-id")).toBe("7");
    });

    it("draws the rows into a list the server renders anew", async () => {
      await mount(viewers(), "stimeo--presence", PresenceController);
      says({ id: "7", name: "Alice" })();

      await morph(viewers().replace('<ul id="list"', '<ul id="other"'), "stimeo--presence");

      expect(byId("other").textContent?.trim()).toBe("Alice");
    });

    it("takes the rows out of a list that is not its own any more", async () => {
      await mount(viewers(), "stimeo--presence", PresenceController);
      says({ id: "7", name: "Alice" })();

      const plain = viewers().replace('data-stimeo--presence-target="list"', "");
      await morph(plain, "stimeo--presence");

      expect(present()).toEqual([]);
    });

    it("says nothing of who is present before it has heard of anyone", async () => {
      await mount(viewers(), "stimeo--presence", PresenceController);

      await morph(viewers(), "stimeo--presence");

      expect(read("host", "data-present", "data-present-count")).toEqual([null, null]);
      expect(byId("count").textContent).toBe("0 here");
    });

    describe.each([
      ["presence", PresenceController, viewers, present],
      [
        "typing-indicator",
        TypingIndicatorController,
        typing,
        () => (byId("status").textContent ? [byId("status").textContent?.split(" ")[0]] : []),
      ],
    ] as const)("%s that moves", (name, controller, page, shown) => {
      const identifier = `stimeo--${name}`;
      const move = async (changes: Readonly<Record<string, string>> = {}) => {
        const own = `data-${identifier}-timeout-value="60"`;
        await mount(page(undefined, own), identifier, controller);
        says({ id: "Alice", name: "Alice" })();
        const host = byId("host");
        for (const [value, declared] of Object.entries(changes)) {
          host.setAttribute(`data-${identifier}-${value}-value`, declared);
        }
        byId("page").append(host);
        await tick();
      };

      it("goes on with who was there, for as long as silence allows", async () => {
        await move();
        expect(shown()).toEqual(["Alice"]);
        await delay(90);
        expect(shown()).toEqual([]);
      });

      it("starts over once it was off the page for a while", async () => {
        await move();
        const host = byId("host");
        host.remove();
        await tick();
        byId("page").append(host);
        await tick();
        expect(shown()).toEqual([]);
      });

      it.each([
        ["who is this client now", { id: "Alice", name: "Alice" }],
        ["of another room", { params: '{"room":"other"}' }],
      ])("leaves out one %s", async (_, changes) => {
        await move(changes);
        expect(shown()).toEqual([]);
        expect(byId("host").outerHTML).not.toMatch(/data-(present|typing)="/);
      });
    });

    it.each([
      ["presence", PresenceController, viewers, "Bob"],
      ["typing-indicator", TypingIndicatorController, typing, "Bob types"],
    ] as const)("%s takes nobody along to the room a morph brings", async (...row) => {
      const [name, controller, page, shown] = row;
      const at = (room: string) =>
        page(undefined, `data-stimeo--${name}-params-value='{"room":"${room}"}'`);
      const people = () => byId(name === "presence" ? "list" : "status").textContent?.trim();
      await mount(at("a"), `stimeo--${name}`, controller);
      says({ id: "Alice", name: "Alice" })();

      await morph(at("b"), `stimeo--${name}`);
      expect(people()).toBe("");
      expect(byId("host").outerHTML).not.toMatch(/data-(present|typing)="true"/);

      says({ id: "Bob", name: "Bob" })();
      await morph(at("b"), `stimeo--${name}`);
      expect(people()).toBe(shown);
    });

    it.each([
      [
        "presence",
        PresenceController,
        viewers,
        ["data-present", "data-present-count", "data-presence-rejected"],
      ],
      [
        "typing-indicator",
        TypingIndicatorController,
        typing,
        ["data-typing", "data-typing-indicator-rejected"],
      ],
    ] as const)("%s gives back what the page said of it", async (name, controller, page, hooks) => {
      const own = hooks.map((hook) => `${hook}="false"`).join(" ");
      await mount(page(undefined, own), `stimeo--${name}`, controller);
      expect(read("host", ...hooks)).toEqual(hooks.map(() => null));

      byId("host").setAttribute("data-controller", "");
      await tick();

      expect(read("host", ...hooks)).toEqual(hooks.map(() => "false"));
    });

    it.each([
      ["presence", PresenceController, viewers(), "data-presence-rejected"],
      ["typing-indicator", TypingIndicatorController, typing(), "data-typing-indicator-rejected"],
    ] as const)("%s keeps its subscription, and what the server said of it", async (...row) => {
      const [name, controller, page, rejected] = row;
      const opened = vi.fn();
      const closed = vi.fn();
      let refuse = () => {};
      setCableConsumer({
        subscriptions: {
          create: (_channel, mixin) => {
            opened();
            refuse = () => mixin.rejected?.();
            return { perform: () => true, unsubscribe: closed };
          },
        },
      });
      await mount(page, `stimeo--${name}`, controller);
      refuse();

      await morph(page, `stimeo--${name}`);
      expect(read("host", rejected)).toEqual(["true"]);
      byId("host").removeAttribute("id");
      await morph(page.replace('id="host"', ""), `stimeo--${name}`);
      const host = query("[data-controller]");
      expect(host.getAttribute(rejected)).toBe("true");
      expect([opened.mock.calls.length, closed.mock.calls.length]).toEqual([1, 0]);

      host.setAttribute("data-controller", "");
      await tick();
      expect(closed).toHaveBeenCalledOnce();
      expect(host.hasAttribute(rejected)).toBe(false);
    });
  });

  describe("draft", () => {
    const identifier = "stimeo--persist";
    const stored = `${identifier}:draft`;
    const draft = (title = "Plan", extra = "", own = "") => `
      <div id="host" HOST ${own} data-${identifier}-key-value="draft"
           data-${identifier}-debounce-value="20">
        <input id="title" name="title" value="${title}">
        <input id="done" name="done" type="checkbox">
        <input id="small" name="size" type="radio" value="S" checked>
        <input id="large" name="size" type="radio" value="L">
        <textarea id="body" name="body">Body</textarea>
        ${extra}
      </div>`;
    const field = (id: string) => byId(id) as HTMLInputElement;
    const values = () => [
      field("title").value,
      field("done").checked,
      field("large").checked,
      field("body").value,
    ];
    const MINE = ["Mine", true, true, "Mine too"];
    const edit = () => {
      field("title").value = "Mine";
      field("done").checked = true;
      field("large").checked = true;
      field("body").value = "Mine too";
      field("body").dispatchEvent(new Event("input", { bubbles: true }));
    };
    const start = async (html = draft()) => {
      await mount(html, identifier, PersistController);
      for (const name of ["restore", "save"]) {
        document.addEventListener(`${identifier}:${name}`, report);
      }
    };
    /** Stores a draft the way an earlier visit of the page left it. */
    const leaveDraft = (title: string) =>
      localStorage.setItem(
        stored,
        JSON.stringify({ version: 1, fields: [{ key: "title", value: title }] }),
      );

    afterEach(() => {
      for (const name of ["restore", "save"]) {
        document.removeEventListener(`${identifier}:${name}`, report);
      }
      localStorage.clear();
    });

    it.each([
      ["was saved", 40, []],
      ["waits to be saved", 0, [`${identifier}:save`]],
    ])("puts what the user typed back without a word when it %s", async (_, wait, reported) => {
      await start();
      edit();
      await delay(wait);
      events.length = 0;

      for (const title of ["Plan", "Theirs"]) await morph(draft(title), identifier);

      expect(values()).toEqual(MINE);
      expect(read("host", "data-persist-restored")).toEqual([null]);
      expect(events).toEqual(reported);
    });

    it("goes on saying that it restored a draft, once", async () => {
      leaveDraft("Mine");
      await start();
      expect(read("host", "data-persist-restored")).toEqual(["true"]);

      const changed = await changedAttributes(byId("page"), async () => {
        for (const _ of [1, 2]) await morph(draft(), identifier);
      });

      expect(field("title").value).toBe("Mine");
      // The morph writes the server's `value` on a field before the draft goes back over it.
      expect(changed.filter((name) => name !== "value")).toEqual([]);
      expect(events).toEqual([]);
    });

    it("goes on saying so where nothing tells its element apart", async () => {
      leaveDraft("Mine");
      const page = draft().replace('id="host"', "");
      await start(page);

      await morph(page, identifier);

      expect(query("[data-controller]").hasAttribute("data-persist-restored")).toBe(true);
      expect(events).toEqual([]);
    });

    it("tells of a field that comes with the morph", async () => {
      localStorage.setItem(
        stored,
        JSON.stringify({ version: 1, fields: [{ key: "late", value: "Mine" }] }),
      );
      await start();

      await morph(draft("Plan", '<input id="late" name="late">'), identifier);

      expect(field("late").value).toBe("Mine");
      expect(events).toEqual([`${identifier}:restore`]);
      expect(read("host", "data-persist-restored")).toEqual(["true"]);
    });

    it("leaves a field that stands for something else to the server", async () => {
      await start(draft("Plan", '<input id="extra" name="street" value="Street">'));
      field("extra").value = "Mine";
      edit();
      await delay(40);

      await morph(draft("Plan", '<input id="extra" name="town" value="Town">'), identifier);

      expect(field("extra").value).toBe("Town");
    });

    describe("another record in the same form", () => {
      const other = (title = "Other") => draft(title).replace('"draft"', '"other"');
      const saved = (key: string) => localStorage.getItem(`${identifier}:${key}`) ?? "";

      it.each([
        ["in place", async (html: string) => morph(html, identifier)],
        ["in another place", async (html: string) => morph(`<div>${html}</div>`, identifier)],
      ])("reads its own values and saves them alone: %s", async (_, render) => {
        await start();
        edit();
        await delay(40);

        for (const _ of [1, 2]) {
          await render(other());
          expect(values()).toEqual(["Other", false, false, "Body"]);
        }

        field("title").dispatchEvent(new Event("input", { bubbles: true }));
        await delay(40);
        expect(saved("draft")).toContain("Mine too");
        expect(saved("other")).toContain("Other");
        expect(saved("other")).not.toContain("Mine");
      });

      it("reads its own draft", async () => {
        localStorage.setItem(
          `${identifier}:other`,
          JSON.stringify({ version: 1, fields: [{ key: "body", value: "Ours" }] }),
        );
        await start();
        edit();
        await delay(40);
        events.length = 0;

        await morph(other(), identifier);

        expect(values()).toEqual(["Other", false, false, "Ours"]);
        expect(events).toEqual([`${identifier}:restore`]);
      });

      it.each([
        ["one after another", 40],
        ["at once", 0],
      ])("leaves the draft with the fields of the record before it: %s", async (_, pause) => {
        const boxed = (page: string, box: string) =>
          page
            .replace(/<input id="title".*<\/textarea>/s, (all) => `<p id="${box}">${all}</p>`)
            .replace(/ id="(title|done|small|large|body)"/g, ` id="${box}-$1"`);
        await mount(boxed(draft(), "one"), identifier, PersistController);
        field("one-title").value = "Mine";
        field("one-title").dispatchEvent(new Event("input", { bubbles: true }));
        await delay(pause);

        await morph(boxed(other(), "two"), identifier);
        expect(field("two-title").value).toBe("Other");
        field("two-body").dispatchEvent(new Event("input", { bubbles: true }));
        await delay(40);

        expect(saved("draft")).toContain("Mine");
        expect(saved("other")).toContain("Other");
        expect(saved("other")).not.toContain("Mine");
      });

      it("does not say it restored a draft where it has none", async () => {
        leaveDraft("Mine");
        await start();

        await morph(`<div>${other()}</div>`, identifier);

        expect(read("host", "data-persist-restored")).toEqual([null]);
      });
    });

    describe("an edit whose save has yet to come", () => {
      const saved = () => localStorage.getItem(stored) ?? "";

      it("is saved as its fields go to the form of another record", async () => {
        const page = (key: string, title: string) =>
          `<section id="${key}">${draft(title).replace('id="host"', "").replace('"draft"', `"${key}"`)}</section>`;
        await start(page("draft", "Plan"));
        edit();

        await morph(page("other", "Other"), identifier);
        await delay(40);

        expect(saved()).toContain("Mine too");
        expect(values()).toEqual(["Other", false, false, "Body"]);
        expect(localStorage.getItem(`${identifier}:other`)).toBeNull();
      });

      it.each([
        "turbo:before-stream-render",
        "turbo:before-frame-morph",
        "turbo:before-frame-render",
      ])("outlives a change of the order of its fields: %s", async (type) => {
        const page = (first: string, last: string) =>
          draft("Plan", `<p id="${first}"></p><p id="${last}"></p>`).replace(
            /(<input id="title".*?>)(.*)(<textarea.*<\/textarea>)/s,
            (all, ...parts) => (first === "a" ? all : [...parts.slice(0, 3)].reverse().join("")),
          );
        await start(page("a", "b"));
        edit();
        const next = document.createElement("div");
        next.innerHTML = page("b", "a");

        // Turbo tells of what is about to render the content of an element, and not of the element.
        byId("host").dispatchEvent(new CustomEvent(type, { bubbles: true }));
        morphContent(byId("host"), next.firstElementChild as Element);
        await tick();

        expect(values()).toEqual(MINE);
        expect(saved()).toContain("Mine too");
      });
    });

    describe("rows that stand for one record each", () => {
      const page = (record: number, title: string, name = "draft") => `
        <div id="host" HOST data-${identifier}-key-value="${name}"
             data-${identifier}-debounce-value="20">
          <p id="title-${record}"><input name="title" value="${title}"></p>
          <p id="body-${record}"><textarea name="body">Body ${record}</textarea></p>
          <p><input id="tag" name="tag" value="Tag"></p>
        </div><p id="news" tabindex="-1"></p>`;
      const saved = () => JSON.parse(localStorage.getItem(stored) ?? "null")?.fields;
      const MINE = [
        { key: "title", value: "Mine" },
        { key: "body", value: "Body 1" },
        { key: "tag", value: "Tag" },
      ];
      /** Has the user type into the title and stay there, until it is saved or before that. */
      const typeTitle = async (wait = 40) => {
        await start(page(1, "Plan"));
        const title = query<HTMLInputElement>("input");
        title.focus();
        title.value = "Mine";
        title.dispatchEvent(new Event("input", { bubbles: true }));
        await delay(wait);
        events.length = 0;
        return title;
      };

      it.each([
        ["the same record", "draft", "Mine"],
        ["the next record", "other", "Theirs"],
      ])("is not written from the fields a morph draws for %s", async (_, key, shown) => {
        const title = await typeTitle();
        const changed = vi.fn();
        title.addEventListener("change", changed);
        reportRemovals();

        await morph(page(2, "Theirs", key), identifier);
        await delay(40);

        expect(changed).toHaveBeenCalledOnce();
        expect(query<HTMLInputElement>("input").value).toBe(shown);
        expect(saved()).toEqual(MINE);
        expect(events).not.toContain(`${identifier}:save`);
        expect(localStorage).toHaveLength(1);
      });

      it("keeps the text of a field that goes without a morph", async () => {
        await typeTitle();
        reportRemovals();

        byId("title-1").remove();
        await delay(40);

        expect(saved()).toEqual(MINE);
        expect(events).toEqual([]);
      });

      describe.each<[string, (field: HTMLElement) => void]>([
        [
          "that a script tells of",
          (field) => field.dispatchEvent(new Event("change", { bubbles: true })),
        ],
        [
          "that the page confirms",
          (field) => {
            field.focus();
            reportLeaving(field, null);
          },
        ],
      ])("with an edit in a morph %s", (_, act) => {
        it.each([
          [
            "the same record",
            "draft",
            [`${identifier}:save`],
            [MINE[0], { key: "body", value: "Body 1" }, MINE[2]],
          ],
          ["the next record", "other", [], MINE],
        ])("waits for the end of the morph, of %s", async (_, key, told, draft) => {
          await typeTitle();
          // Told once the morph has drawn the rows ahead of the field, which hold no draft yet.
          const edit = () => {
            if (!document.getElementById("title-2")) return;
            document.removeEventListener("turbo:before-morph-element", edit);
            act(byId("tag"));
          };
          document.addEventListener("turbo:before-morph-element", edit);

          await morph(page(2, "Theirs", key), identifier);
          await delay(40);

          expect(saved()).toEqual(draft);
          expect(events.filter((name) => name.endsWith(":save"))).toEqual(told);
          expect(localStorage).toHaveLength(1);
        });
      });

      it("hears a user whose focus the page moves as a morph runs", async () => {
        await typeTitle();
        const tag = byId("tag") as HTMLInputElement;
        tag.setAttribute("data-turbo-permanent", "");
        tag.focus();
        tag.value = "Ours";
        byId("news").addEventListener("turbo:morph-element", () =>
          reportLeaving(tag, byId("news")),
        );

        await morph(page(1, "Plan"), identifier);
        await delay(40);

        expect(saved()).toEqual([MINE[0], MINE[1], { key: "tag", value: "Ours" }]);
      });

      it("saves nothing for a field it hears of once it is unloaded", async () => {
        const title = await typeTitle();

        reportLeaving(title, null);
        application.unload(identifier);
        await delay(40);

        expect(events).toEqual([]);
      });
    });

    it.each([
      ["the form keeps no draft any more", "", ""],
      ["the draft leaves it out", `data-${identifier}-exclude-value='["title"]'`, identifier],
    ])("leaves a field to the server once %s", async (_, own, names) => {
      await start();
      edit();
      await delay(40);

      await morph(draft("Theirs", "", own), names);

      expect(field("title").value).toBe("Theirs");
    });

    it("leaves a field to the server once another draft owns it", async () => {
      const page = (owner: string, title: string) => `
        <div id="host" HOST data-${identifier}-key-value="draft">
          <div ${owner}><input id="title" name="title" value="${title}"></div>
        </div>`;
      await start(page("", "Plan"));
      field("title").value = "Mine";
      field("title").dispatchEvent(new Event("input", { bubbles: true }));

      await morph(page(`data-controller="${identifier}"`, "Theirs"), identifier);

      expect(field("title").value).toBe("Theirs");
    });

    it("leaves every field to the server once the draft is cleared", async () => {
      await start();
      edit();
      await delay(40);
      const controller = application.getControllerForElementAndIdentifier(
        byId("host"),
        identifier,
      ) as PersistController;
      controller.clear();

      await morph(draft("Theirs"), identifier);

      expect(field("title").value).toBe("Theirs");
      expect(field("body").value).toBe("Body");
    });

    it("keeps the draft through a move, and says so once", async () => {
      leaveDraft("Mine");
      await start();
      const changed = await changedAttributes(byId("host"), async () => {
        byId("page").append(byId("host"));
        await tick();
      });

      expect(changed).toEqual([]);
      expect(field("title").value).toBe("Mine");
      expect(events).toEqual([]);
    });

    it("tells again of a draft it finds after its element was away", async () => {
      leaveDraft("Mine");
      await start();
      const host = byId("host");
      host.remove();
      await tick();
      expect(host.hasAttribute("data-persist-restored")).toBe(false);

      byId("page").append(host);
      await tick();

      expect(events).toEqual([`${identifier}:restore`]);
      expect(read("host", "data-persist-restored")).toEqual(["true"]);
    });

    it("gives the author's attribute back once its identifier is gone", async () => {
      leaveDraft("Mine");
      await start(draft("Plan", "", 'data-persist-restored="false"'));
      expect(read("host", "data-persist-restored")).toEqual(["true"]);

      byId("host").removeAttribute("data-controller");
      await tick();

      expect(read("host", "data-persist-restored")).toEqual(["false"]);
    });
  });

  describe("log that moves", () => {
    const identifier = "stimeo--stick-to-bottom";
    /** Moves the log at `top` of a page that asks for the end of it, and counts the jumps. */
    const moveAt = async (top: number) => {
      await mount(messages(), identifier, StickToBottomController);
      await readUp();
      const log = byId("host");
      log.scrollTop = top;
      log.dispatchEvent(new Event("scroll"));
      const jump = vi.spyOn(log, "scrollTo").mockReturnValue(undefined);
      byId("page").append(log);
      await tick();
      return jump;
    };

    it("stays where the reader is, with what arrived still announced", async () => {
      const jump = await moveAt(200);

      expect(jump).not.toHaveBeenCalled();
      expect(read("host", "data-pinned", "data-has-new")).toEqual([null, "true"]);
      expect(read("jump", "hidden")).toEqual([null]);
    });

    it("stays at its end while it follows what arrives", async () => {
      const jump = await moveAt(400);

      expect(jump).toHaveBeenCalledExactlyOnceWith({ top: 500, behavior: "instant" });
      expect(read("host", "data-pinned", "data-has-new")).toEqual(["true", null]);
    });

    it("leaves the page with its state", async () => {
      await mount(messages(), identifier, StickToBottomController);
      await readUp();
      const log = byId("host");

      log.remove();
      await tick();

      expect(log.getAttribute("data-has-new")).toBe("true");
    });

    it("gives the author's markup back once its identifier is gone", async () => {
      await mount(messages(), identifier, StickToBottomController);
      await readUp();

      byId("host").removeAttribute("data-controller");
      await tick();

      expect(read("host", "data-pinned", "data-has-new")).toEqual([null, null]);
      expect(read("jump", "hidden")).toEqual([""]);
    });
  });

  describe("scrollspy", () => {
    const identifier = "stimeo--scrollspy";
    const link = `data-${identifier}-target`;
    const contents = (id = (place: number) => `id="link${place}"`) => `
      <nav id="host" HOST data-${identifier}-focus-section-value="true">${[1, 2]
        .map((place) => `<a ${id(place)} href="#part${place}" ${link}="link">${place}</a>`)
        .join("")}</nav>
      <section id="part1">One</section><section id="part2">Two</section>
      <button id="elsewhere">Elsewhere</button>`;
    /** Scrolls so that the section at `place` is the one at the trigger line. */
    const reach = (place: number) => {
      for (const at of [1, 2]) {
        vi.spyOn(byId(`part${at}`), "getBoundingClientRect").mockReturnValue(
          new DOMRect(0, (at - place) * 300, 100, 100),
        );
      }
      reportEntry({ target: byId(`part${place}`), isIntersecting: true });
      reportEntry({ target: byId(`part${3 - place}`), isIntersecting: false });
    };
    const follow = (place: number) => {
      const controller = application.getControllerForElementAndIdentifier(
        byId("host"),
        identifier,
      ) as ScrollspyController;
      byId(`link${place}`).focus();
      controller.scrollTo(byId(`link${place}`));
    };
    const current = () =>
      [...document.querySelectorAll("a")].map((anchor) => anchor.getAttribute("aria-current"));

    it("leaves focus in the section the reader followed a link to", async () => {
      await mount(contents(), identifier, ScrollspyController);
      follow(2);
      expect(document.activeElement).toBe(byId("part2"));

      const changed = await changedAttributes(byId("page"), async () => {
        for (const _ of [1, 2]) await morph(contents(), identifier);
      });

      expect(changed).toEqual([]);
      expect(document.activeElement).toBe(byId("part2"));
      expect(read("part2", "tabindex")).toEqual(["-1"]);
    });

    it("gives the section back once its identifier is gone, unless it holds focus", async () => {
      await mount(contents(), identifier, ScrollspyController);
      follow(1);
      follow(2);

      byId("host").removeAttribute("data-controller");
      await tick();

      expect(read("part1", "tabindex", `data-${identifier}-tabindex-loan`)).toEqual([null, null]);
      expect(read("part2", "tabindex")).toEqual(["-1"]);
      byId("elsewhere").focus();
      await morph(contents().replace("HOST", "").trim(), "");
      expect(read("part2", "tabindex", `data-${identifier}-tabindex-loan`)).toEqual([null, null]);
    });

    it("gives back the tabindex a page restored from the cache carries", async () => {
      await mount(contents(), identifier, ScrollspyController);
      const mark = `data-${identifier}-tabindex-loan`;
      follow(1);
      follow(2);
      expect(["part1", "part2"].map((id) => read(id, "tabindex", mark))).toEqual([
        ["-1", "-1"],
        ["-1", "-1"],
      ]);

      application = await restoreFromCache(application, (restored) =>
        restored.register(identifier, ScrollspyController),
      );

      expect(["part1", "part2"].map((id) => read(id, "tabindex", mark))).toEqual([
        [null, null],
        [null, null],
      ]);
    });

    it("leaves a section to the contents that lent to it when others join the page", async () => {
      await mount(contents(), identifier, ScrollspyController);
      follow(2);
      byId("elsewhere").focus();
      const others = byId("host").cloneNode(true) as HTMLElement;
      others.id = "others";

      byId("page").append(others);
      await tick();

      expect(read("part2", "tabindex")).toEqual(["-1"]);
    });

    it("leaves the current location marked, whether or not the links have an id", async () => {
      await mount(contents(), identifier, ScrollspyController);
      reach(2);
      expect(current()).toEqual([null, "location"]);

      expect(await changedAttributes(byId("page"), () => morph(contents(), identifier))).toEqual(
        [],
      );
      expect(current()).toEqual([null, "location"]);

      await morph(
        contents(() => ""),
        identifier,
      );
      expect(current()).toEqual([null, "location"]);
    });

    it("says nothing when a morph moves the contents, whose links have no id", async () => {
      const at = (second: boolean) => {
        const [nav = "", ...rest] = contents(() => "").split("</nav>");
        const [first, last] = second ? ["", `${nav}</nav>`] : [`${nav}</nav>`, ""];
        return `<div id="first">${first}</div>${rest.join("")}<div id="second">${last}</div>`;
      };
      await mount(at(false), identifier, ScrollspyController);
      reach(2);
      document.addEventListener(`${identifier}:change`, report);

      await morph(at(true), identifier);
      reach(2);
      document.removeEventListener(`${identifier}:change`, report);

      expect(byId("second").contains(byId("host"))).toBe(true);
      expect(current()).toEqual([null, "location"]);
      expect(events).toEqual([]);
    });

    it("marks one link though another's target attribute is away for a moment", async () => {
      await mount(contents(), identifier, ScrollspyController);
      reach(2);

      byId("link2").removeAttribute(link);
      reach(1);
      byId("link2").setAttribute(link, "link");
      await tick();

      expect(current()).toEqual(["location", null]);
    });

    it("gives back a link that lost the attribute while the contents were off the page", async () => {
      await mount(contents(), identifier, ScrollspyController);
      reach(2);
      const [host, page, second] = [byId("host"), byId("page"), byId("link2")];
      host.remove();
      await tick();
      second.removeAttribute(link);

      page.prepend(host);
      await tick();

      expect(current()).toEqual([null, null]);
    });
  });

  describe("theme", () => {
    const identifier = "stimeo--theme";
    const mode = () => query("[data-controller]").getAttribute(`data-${identifier}-mode-value`);

    it("shows the stored choice where nothing tells the group apart, and the server's without one", async () => {
      await mount(themes("light", "", ""), identifier, ThemeController);
      byId("dark").click();
      await morph(themes("light", "", ""), identifier);
      expect(mode()).toBe("dark");

      localStorage.clear();
      await morph(themes("light", "", ""), identifier);
      expect(mode()).toBe("light");
      expect(read("light", "aria-checked", "tabindex")).toEqual(["true", "0"]);
    });

    it("keeps the choice on a page that leaves", async () => {
      await mount(themes(), identifier, ThemeController);
      byId("dark").click();
      const host = byId("host");
      host.remove();
      await tick();
      expect(host.getAttribute(`data-${identifier}-mode-value`)).toBe("dark");
    });
  });

  describe("splitter", () => {
    const identifier = "stimeo--resizable";
    const heard: unknown[] = [];
    const hear = ({ type, detail }: Event & { detail?: { value: number } }) =>
      heard.push([type.slice(identifier.length + 1), detail?.value]);
    beforeEach(() => {
      for (const name of ResizableController.events) {
        document.addEventListener(`${identifier}:${name}`, hear);
      }
    });
    afterEach(() => {
      for (const name of ResizableController.events) {
        document.removeEventListener(`${identifier}:${name}`, hear);
      }
      heard.length = 0;
    });
    const position = () => byId("bar").getAttribute("aria-valuenow");

    it("reports a drag that a morph came in on once, as it ends", async () => {
      await mount(splitter(), identifier, ResizableController);
      point("down", 50);
      point("move", 60);
      await morph(splitter(), identifier);
      point("move", 65);
      expect(heard).toEqual([]);

      point("up", 65);
      expect(heard).toEqual([["change", 65]]);
      expect(byId("host").hasAttribute("data-dragging")).toBe(false);
    });

    it.each([
      ["goes back to where it was before it was collapsed", 'id="host"', "60", "60"],
      ["opens fully where it can stand for another item", "", "20", "100"],
    ])("%s", async (_, id, rendered, opened) => {
      await mount(splitter("60", { id }), identifier, ResizableController);
      typeKey(byId("bar"), "Enter");

      await morph(splitter(rendered, { id }), identifier);
      expect(position()).toBe("20");
      typeKey(byId("bar"), "Enter");

      expect(position()).toBe(opened);
    });

    it("starts over from the server's position where nothing tells it apart", async () => {
      await mount(splitter("50", { id: "" }), identifier, ResizableController);
      typeKey(byId("bar"), "End");
      await morph(splitter("50", { id: "" }), identifier);

      expect(position()).toBe("50");
      expect(heard).toEqual([
        ["change", 100],
        ["reconcile", 50],
      ]);
    });

    it("gives everything back with its identifier, and the separator with its own mark", async () => {
      await mount(splitter("50", { bar: 'aria-valuenow="50"' }), identifier, ResizableController);
      typeKey(byId("bar"), "End");
      byId("bar").removeAttribute("data-stimeo--resizable-target");
      await tick();
      expect(read("bar", "aria-valuenow", "aria-valuemax")).toEqual(["50", null]);

      byId("host").removeAttribute("data-controller");
      await tick();
      expect(splitters.shows()).toEqual(["50", null, "", "50", null, null]);
    });

    it("keeps the position on a page the visitor leaves", async () => {
      await mount(splitter(), identifier, ResizableController);
      typeKey(byId("bar"), "End");
      const host = byId("host");
      host.remove();
      await tick();
      expect(host.getAttribute("data-stimeo--resizable-value-value")).toBe("100");
      expect(host.style.getPropertyValue("--stimeo--resizable-fraction")).toBe("1");
    });
  });

  describe("focus scope", () => {
    const identifier = "stimeo--focus";
    const heard: string[] = [];
    const hear = ({ type }: Event) => heard.push(type.slice(identifier.length + 1));
    beforeEach(() => {
      for (const name of FocusController.events) {
        document.addEventListener(`${identifier}:${name}`, hear);
      }
    });
    afterEach(() => {
      for (const name of FocusController.events) {
        document.removeEventListener(`${identifier}:${name}`, hear);
      }
      heard.length = 0;
    });
    const own = () => query("[data-controller]");

    it("says it still traps where the server turned it on and nothing tells it apart", async () => {
      const page = scope('data-stimeo--focus-trap-value="true"', "");
      await mount(page, identifier, FocusController);
      heard.length = 0;

      await morph(page, identifier);

      expect(own().getAttribute("data-focus-trapped")).toBe("true");
      expect(cycles()).toBe(true);
      expect(heard).toEqual([]);
    });

    it("lets the visitor out of one that nothing tells apart", async () => {
      const page = scope("", "");
      await mount(page, identifier, FocusController);
      byId("opener").focus();
      // Within one task, Stimulus sees no change of the Value.
      own().dispatchEvent(new CustomEvent("open"));
      await morph(page, identifier);

      expect(own().hasAttribute("data-focus-trapped")).toBe(false);
      expect(document.activeElement).toBe(byId("opener"));
      expect(heard).toEqual(["activate", "deactivate"]);
    });

    describe("that a morph moves to another parent", () => {
      const at = (second: boolean, own = "", place = "") => {
        const [opener = "", host = ""] = scope(own).split("</button>\n  <div ");
        const moved = `<div ${host}`;
        return `${opener}</button>
          <div id="first">${second ? "" : moved}</div>
          <div id="second" ${place}>${second ? moved : ""}</div>
          <button id="outside">Outside</button>`;
      };
      const enter = async (own = "") => {
        await mount(at(false, own), identifier, FocusController);
        byId("opener").focus();
        send("open");
        await tick();
        heard.length = 0;
      };
      const leave = () => {
        typeKey(byId("host"), "Escape");
      };

      it.each([
        ["first", "field"],
        ["last", "last"],
      ])("keeps focus on its %s control, and the way back to the opener", async (_, id) => {
        await enter();
        byId(id).focus();

        await morph(at(true), identifier);

        expect(byId("second").contains(byId("host"))).toBe(true);
        expect(scopes.shows()).toEqual(["true", "true", id]);
        expect(heard).toEqual([]);
        leave();
        expect(document.activeElement).toBe(byId("opener"));
        expect(heard).toEqual(["deactivate"]);
      });

      it.each([
        ["on another control of the page", () => byId("outside").focus(), "outside"],
        ["nowhere", () => byId("field").blur(), ""],
        [
          "nowhere, after a control outside the scope,",
          async () => {
            byId("outside").focus();
            await delay(0);
            byId("outside").blur();
          },
          "",
        ],
      ])("leaves focus %s where the user left it", async (_, go, id) => {
        await enter();
        await go();
        // Focus put down by the user is told from a move by the task it happens in.
        await delay(0);

        await morph(at(true), identifier);

        expect(scopes.shows()).toEqual(["true", "true", id]);
      });

      it("gives focus back to the control that an engine reports as the move takes it out", async () => {
        await enter();
        byId("last").focus();
        await delay(0);

        byId("last").blur();
        byId("second").append(byId("host"));
        expect(document.activeElement).toBe(document.body);
        await delay(0);

        expect(scopes.shows()).toEqual(["true", "true", "last"]);
        expect(heard).toEqual([]);
      });

      it("keeps the rest of the page out of reach around its new place", async () => {
        const own = 'data-stimeo--focus-inert-value="true"';
        await enter(own);
        byId("last").focus();
        const inert = () =>
          ["opener", "first", "second", "outside"].filter((id) => byId(id).hasAttribute("inert"));
        expect(inert()).toEqual(["opener", "second", "outside"]);

        byId("second").append(byId("host"));
        await tick();

        expect(inert()).toEqual(["opener", "first", "outside"]);
        expect(scopes.shows()).toEqual(["true", "true", "last"]);
        leave();
        expect(inert()).toEqual([]);
        expect(document.activeElement).toBe(byId("opener"));
      });

      it.each([
        ["the server turns it off", 'data-stimeo--focus-trap-value="false"', ""],
        ["its new place is hidden", "", "hidden"],
      ])("releases it as ever where %s", async (_, own, place) => {
        await enter();

        await morph(at(true, own, place), identifier);

        expect(scopes.shows()).toEqual(["false", null, "opener"]);
        expect(heard).toEqual(["deactivate"]);
      });

      describe("with focus from before it connected", () => {
        const own = `data-${identifier}-trap-value="true" data-${identifier}-auto-value="false"`;
        const connectOver = async (id: string) => {
          await mount(at(false, own), identifier, FocusController);
          application.unload(identifier);
          byId(id).focus();
          application.register(identifier, FocusController);
          await tick();
        };

        it("keeps that focus", async () => {
          await connectOver("last");

          await morph(at(true, own), identifier);

          expect(scopes.shows()).toEqual(["true", "true", "last"]);
        });

        it("takes no part in the focus outside it", async () => {
          await connectOver("outside");
          const focus = vi.spyOn(byId("outside"), "focus");
          const outside = '<button id="outside">Outside</button>';

          await morph(at(true, own).replace(outside, `<p>${outside}</p>`), identifier);

          // The page gives it back to what the morph moves, once.
          expect(scopes.shows()).toEqual(["true", "true", "outside"]);
          expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
        });
      });

      it("releases one that was turned on and off again as it moved", async () => {
        const off = `data-${identifier}-trap-value="false"`;
        await mount(at(false, off), identifier, FocusController);
        byId("opener").focus();

        // Stimulus tells of no Value that is what it was.
        send("open");
        byId("host").setAttribute(`data-${identifier}-trap-value`, "false");
        byId("second").append(byId("host"));
        await tick();

        expect(scopes.shows()).toEqual(["false", null, "opener"]);
        expect(heard).toEqual(["activate", "deactivate"]);
      });

      it("turns it on with focus where the server does", async () => {
        await mount(at(false), identifier, FocusController);

        await morph(at(true, 'data-stimeo--focus-trap-value="true"'), identifier);

        expect(scopes.shows()).toEqual(["true", "true", "field"]);
        expect(heard).toEqual(["activate"]);
      });
    });

    it("gives its declaration back with its identifier, and keeps it on a page that leaves", async () => {
      await mount(scope(), identifier, FocusController);
      send("open");
      await tick();
      const host = byId("host");
      const parent = host.parentElement as HTMLElement;
      host.remove();
      await tick();
      expect(host.getAttribute("data-stimeo--focus-trap-value")).toBe("true");

      parent.append(host);
      await tick();
      expect(scopes.shows()).toEqual(["true", "true", "field"]);
      expect(heard).toEqual(["activate"]);

      host.removeAttribute("data-controller");
      await tick();
      expect(host.hasAttribute("data-stimeo--focus-trap-value")).toBe(false);
      expect(host.hasAttribute("data-focus-trapped")).toBe(false);
    });
  });

  describe("optimistic form", () => {
    const identifier = "stimeo--optimistic";
    const shown = optimistics.shows;
    const settled: string[] = [];
    const hear = ({ type }: Event) => settled.push(type.slice(identifier.length + 1));
    beforeEach(() => {
      for (const name of OptimisticController.events) {
        document.addEventListener(`${identifier}:${name}`, hear);
      }
    });
    afterEach(() => {
      for (const name of OptimisticController.events) {
        document.removeEventListener(`${identifier}:${name}`, hear);
      }
      settled.length = 0;
    });
    const start = async (page = optimistic()) => {
      await mount(page, identifier, OptimisticController);
      submission("start");
      expect(shown()).toEqual(optimistics.acted);
    };

    it("shows its state on faces without an id, too", async () => {
      const page = optimistic({ ids: false });
      await start(page);
      for (const _ of [1, 2]) await morph(page, identifier);
      expect(shown()).toEqual(optimistics.acted);

      submission("end", false);
      expect(shown()).toEqual([null, null, null, ""]);
      expect(settled).toEqual(["rollback"]);
    });

    it("goes back to what the server rendered last once the submission fails", async () => {
      await start();
      await morph(optimistic({ off: "hidden", on: "" }), identifier);
      submission("end", false);

      expect(shown()).toEqual([null, null, "", null]);
      expect(settled).toEqual(["rollback"]);
    });

    it("hands focus inside a face on before a failure hides it again", async () => {
      const button = (id: string) => `<button id="${id}">${id}</button>`;
      const page = optimistic()
        .replace("Liked", button("undo"))
        .replace("</div>", `${button("next")}</div>`);
      await start(page);
      byId("undo").focus();
      submission("end", false);
      expect(document.activeElement).toBe(byId("next"));
    });

    it("leaves the page to the server once the submission succeeded", async () => {
      await start();
      submission("end", true);
      expect(shown()).toEqual([null, null, "", null]);

      await morph(optimistic(), identifier);

      expect(shown()).toEqual([null, null, null, ""]);
      expect(settled).toEqual(["commit"]);
    });

    it("follows the server with every part of it where nothing tells the form apart", async () => {
      const page = optimistic().replace('id="host"', "");
      await mount(page, identifier, OptimisticController);
      const form = query("[data-controller]");
      const end = { detail: { success: false } };
      form.dispatchEvent(new CustomEvent("turbo:submit-start"));
      expect(query("b").hidden).toBe(false);

      await morph(page, identifier);

      expect(form.hasAttribute("data-optimistic")).toBe(false);
      expect([query("i").hidden, query("b").hidden]).toEqual([false, true]);
      form.dispatchEvent(new CustomEvent("turbo:submit-end", end));
      expect([query("i").hidden, query("b").hidden]).toEqual([false, true]);
      expect(settled).toEqual(["rollback"]);
    });

    it.each(["i", "b"])("gives a face back that stops being one: %s", async (face) => {
      await start();
      const authored = face === "b";
      query(face).removeAttribute("data-stimeo--optimistic-target");
      await tick();
      expect(query(face).hidden).toBe(authored);

      submission("end", true);
      expect(query(face).hidden).toBe(authored);
    });

    it("gives everything back where the component leaves the form", async () => {
      await start();
      byId("host").removeAttribute("data-controller");
      await tick();

      expect(shown()).toEqual([null, null, null, ""]);
      expect(document.querySelectorAll("[data-stimeo--optimistic-hidden-lease]")).toHaveLength(0);
    });
  });

  describe("highlight", () => {
    const row = (name: string, id: string, own = "") => `<li ${id} ${own}>${name}</li>`;
    /** A row that highlights itself, and one the list highlights as it arrives. */
    const kinds = [
      ["itself", "", 'data-controller="stimeo--highlight"'],
      [
        "a row that arrives",
        'data-controller="stimeo--highlight" data-stimeo--highlight-observe-value="true"',
        "",
      ],
    ] as const;
    const hook = () => query("li").getAttribute("data-highlight");

    it.each(
      kinds.flatMap(([name, list, own]) => [
        [`keeps the emphasis of ${name} with an id`, list, own, 'id="a"', "true"] as const,
        [`ends the emphasis of ${name} without an id`, list, own, "", null] as const,
      ]),
    )("%s", async (_, list, own, id, kept) => {
      const page = (...rows: string[]) =>
        `<ul id="list" ${list} data-stimeo--highlight-duration-value="600">${rows.join("")}</ul>`;
      const timed = own && `${own} data-stimeo--highlight-duration-value="600"`;
      await mount(page(), "stimeo--highlight", HighlightController);
      for (const type of ["start", "end"]) {
        document.addEventListener(`stimeo--highlight:${type}`, report);
      }
      byId("list").innerHTML = row("New", id, timed);
      await tick();
      expect(hook()).toBe("true");

      await morph(page(row("New", id, timed)), "stimeo--highlight");
      expect(hook()).toBe(kept);
      expect(events).toEqual(["stimeo--highlight:start"]);

      const both = ["stimeo--highlight:start", "stimeo--highlight:end"];
      await vi.waitFor(() => expect(events).toEqual(both), { timeout: 3000 });
      expect(hook()).toBeNull();
      for (const type of ["start", "end"]) {
        document.removeEventListener(`stimeo--highlight:${type}`, report);
      }
    });

    it("starts a copy of the page restored in the middle of an emphasis without it", async () => {
      await mount(`<ul id="list" ${kinds[1][1]}></ul>`, "stimeo--highlight", HighlightController);
      byId("list").innerHTML = row("New", 'id="a"');
      await tick();
      expect(hook()).toBe("true");

      application = await restoreFromCache(application, (restored) =>
        restored.register("stimeo--highlight", HighlightController),
      );

      expect(byId("a").getAttributeNames()).toEqual(["id"]);
    });

    it("gives the rows their own look back once the list loses the identifier", async () => {
      await mount(`<ul id="list" ${kinds[1][1]}></ul>`, "stimeo--highlight", HighlightController);
      byId("list").innerHTML = row("New", 'id="a"');
      await tick();
      expect(hook()).toBe("true");

      byId("list").removeAttribute("data-controller");
      await tick();

      expect(byId("a").getAttributeNames()).toEqual(["id"]);
    });
  });

  describe("lazy frame", () => {
    const frame = ({ id = "comments", url = "/comments", own = "", controller = "HOST" } = {}) =>
      `<turbo-frame id="${id}" ${controller} ${own}
          data-stimeo--lazy-frame-url-value="${url}">Loading…</turbo-frame>`;
    const state = () => {
      const element = query("turbo-frame");
      return ["src", "data-lazy-loaded"].map((name) => element.getAttribute(name));
    };
    const text = () => query("turbo-frame").textContent;
    /** The frame comes into view, and what the request answered fills it. */
    const load = () => {
      place("on screen");
      query("turbo-frame").innerHTML = "<p>Three comments</p>";
    };
    const start = async (html = frame()) => {
      // Turbo requests what `src` names, and nothing answers here.
      vi.spyOn(window, "fetch").mockReturnValue(new Promise(() => {}));
      await mount(html, "stimeo--lazy-frame", LazyFrameController);
      document.addEventListener("stimeo--lazy-frame:load", report);
    };
    afterEach(() => document.removeEventListener("stimeo--lazy-frame:load", report));

    it("keeps what it loaded while the server renders the page before the load", async () => {
      await start();
      load();
      events.length = 0;
      const content = query("turbo-frame p");

      for (const own of ["", 'class="wide"']) {
        await morph(frame({ own }), "stimeo--lazy-frame");
        expect(state()).toEqual(["/comments", "true"]);
        expect(query("turbo-frame p")).toBe(content);
      }

      place("on screen");
      expect(events).toEqual([]);
    });

    it("keeps the request it has just made", async () => {
      await start();
      place("on screen");

      await morph(frame(), "stimeo--lazy-frame");

      expect(state()).toEqual(["/comments", "true"]);
    });

    it("loads the next address the server gives it, in its turn", async () => {
      await start();
      load();
      events.length = 0;

      await morph(frame({ url: "/more" }), "stimeo--lazy-frame");
      expect(state()).toEqual([null, null]);
      expect(text()).toBe("Loading…");
      expect(events).toEqual([]);

      place("below");
      expect(state()).toEqual([null, null]);
      place("on screen");
      expect(state()).toEqual(["/more", "true"]);
      expect(events).toEqual(["stimeo--lazy-frame:load"]);
    });

    it("loads the next address when focus reaches the frame", async () => {
      await start();
      load();
      await morph(frame({ url: "/more" }), "stimeo--lazy-frame");

      query("turbo-frame").dispatchEvent(new FocusEvent("focusin"));

      expect(state()).toEqual(["/more", "true"]);
    });

    it("waits for nothing once the server takes the address away", async () => {
      const once = 'data-stimeo--lazy-frame-once-value="false"';
      await start(frame({ own: once }));
      load();
      expect(observers.size).toBe(1);

      await morph(frame({ own: once, url: "" }), "stimeo--lazy-frame");

      expect(observers.size).toBe(0);
    });

    it("takes over what the server renders before the load", async () => {
      await start();

      await morph(frame({ own: 'class="wide"' }), "stimeo--lazy-frame");

      expect(query("turbo-frame").className).toBe("wide");
      place("on screen");
      expect(state()).toEqual(["/comments", "true"]);
    });

    it("is another frame under another id", async () => {
      await start(`<div>${frame()}</div>`);
      load();

      await morph(`<div>${frame({ id: "reviews" })}</div>`, "stimeo--lazy-frame");

      expect(state()).toEqual([null, null]);
      expect(text()).toBe("Loading…");
    });

    it("leaves the frame to the server once its identifier is gone", async () => {
      await start();
      load();

      await morph(frame({ controller: "" }), "stimeo--lazy-frame");

      expect(state()).toEqual([null, null]);
      expect(text()).toBe("Loading…");
    });

    it("leaves the morph of what it loaded to the server", async () => {
      await start();
      load();
      const rendered = document.createElement("p");
      rendered.textContent = "Four comments";

      morphElement(query("turbo-frame p"), rendered);

      expect(text()).toBe("Four comments");
    });

    it("lets the server take the whole frame away", async () => {
      await start();
      load();

      await morph("<p>Closed</p>", "stimeo--lazy-frame");

      expect(document.querySelector("turbo-frame")).toBeNull();
    });
  });

  describe("announcer", () => {
    const identifier = "stimeo--announcer";
    const announcer = (content = "") =>
      `<div id="host" HOST data-stimeo--announcer-clear-after-value="600">${content}</div>`;
    const region = (own = "", level = "polite") =>
      `<div aria-live="${level}" ${own} data-stimeo--announcer-target="${level}"></div>`;
    const regions = () => [...byId("host").querySelectorAll<HTMLElement>("[aria-live]")];
    const texts = () => regions().map((element) => element.textContent);
    const say = async (...messages: string[]) => {
      for (const message of messages) {
        byId("host").dispatchEvent(
          new CustomEvent(`${identifier}:announce`, { detail: { message } }),
        );
      }
      await delay(5);
    };
    const kinds = [
      ["regions of its own", ""],
      ["the page's regions", region() + region("", "assertive")],
    ] as const;

    it.each(kinds)("keeps the message in %s for its time", async (_, content) => {
      await mount(announcer(content), identifier, AnnouncerController);
      await say("Saved");
      const before = regions();
      expect(texts()).toEqual(["Saved", ""]);

      const added: Node[] = [];
      const watch = new MutationObserver((records) => {
        for (const { addedNodes } of records) added.push(...addedNodes);
      });
      watch.observe(byId("host"), { childList: true, subtree: true });
      for (const _pass of [1, 2]) await morph(announcer(content), identifier);
      watch.disconnect();

      expect(regions()).toEqual(before);
      expect(texts()).toEqual(["Saved", ""]);
      expect(added).toEqual([]);
      await vi.waitFor(() => expect(texts()).toEqual(["", ""]), { timeout: 3000 });
    });

    it("keeps its own regions apart from what the server renders beside them", async () => {
      await mount(announcer(), identifier, AnnouncerController);
      const before = regions();

      await morph(announcer("<div>News</div><div>More</div>"), identifier);

      expect(regions()).toEqual(before);
      expect(byId("host").textContent).toBe("NewsMore");
    });

    it("leaves the page's region to the server before and after a message", async () => {
      await mount(announcer(region()), identifier, AnnouncerController);
      const own = () => regions()[0]?.className;
      await morph(announcer(region('class="a"')), identifier);
      expect(own()).toBe("a");

      await say("Saved");
      await morph(announcer(region('class="b"')), identifier);
      expect(own()).toBe("a");

      await vi.waitFor(() => expect(texts()).toEqual(["", ""]), { timeout: 3000 });
      await morph(announcer(region('class="b"')), identifier);
      expect(own()).toBe("b");
    });

    it("says the next message in a region that comes with its container", async () => {
      const boxed = (box: string) =>
        announcer(`<section id="${box}">${region(`id="${box}-region"`)}</section>`);
      await mount(boxed("one"), identifier, AnnouncerController);
      await say("Saved");
      const [before] = regions();

      await morph(boxed("two"), identifier);
      expect(before?.isConnected).toBe(false);
      expect(byId("two-region").textContent).toBe("");

      await say("Sent");
      expect(byId("two-region").textContent).toBe("Sent");
      await vi.waitFor(() => expect(byId("two-region").textContent).toBe(""), { timeout: 3000 });
    });

    it("leaves a region the server gives another part to the server", async () => {
      await mount(announcer(region()), identifier, AnnouncerController);
      await say("Saved");

      await morph(announcer(region("", "assertive")), identifier);

      expect(byId("host").querySelector("[data-stimeo--announcer-target=polite]")).toBeNull();
      expect(byId("host").textContent).toBe("");
    });

    it.each(kinds)("leaves %s to a page that announces nothing", async (_, content) => {
      await mount(announcer(content), identifier, AnnouncerController);
      await say("Saved");

      await morph(announcer(content), "");

      const server = document.createElement("div");
      server.innerHTML = content;
      expect(byId("host").innerHTML).toBe(server.innerHTML);
    });

    it("lets its regions go with the server's page once it is unloaded", async () => {
      await mount(announcer(region()), identifier, AnnouncerController);
      await say("Saved");
      application.unload(identifier);
      await tick();

      await morph(announcer(region()), identifier);

      expect(regions()).toHaveLength(1);
      expect(texts()).toEqual([""]);
    });
  });

  describe("notifications", () => {
    const toasts = (items = "", own = "") => `
      <div id="host" HOST ${own}>
        <ol id="list" data-stimeo--toast-target="list">${items}</ol>
        <template data-stimeo--toast-target="template">
          <li data-stimeo--toast-target="item"><span data-toast-slot="message"></span></li>
        </template>
      </div>`;
    const toast = (id: string, text = "Saved") =>
      `<li ${id && `id="${id}"`} data-stimeo--toast-target="item">
         <span data-toast-slot="message">${text}</span>
         <button type="button" data-toast-dismiss>Close</button></li>`;
    const flashes = (messages = "", own = "") => `
      <div id="host" HOST ${own}>
        <div id="list" data-stimeo--flash-target="region">${messages}</div>
      </div>`;
    const flash = (id: string, text = "Saved") =>
      `<div ${id && `id="${id}"`} data-stimeo--flash-target="message">${text}
         <button type="button" data-action="stimeo--flash#dismiss">Close</button></div>`;
    const kinds = [
      { name: "toast", controller: ToastController, region: toasts, notice: toast },
      { name: "flash", controller: FlashController, region: flashes, notice: flash },
    ] as const;
    const shown = () =>
      [...byId("list").children].map((notice) =>
        notice.textContent?.replace(/\s+/g, " ").replace("Close", "").trim(),
      );
    const show = (message: string) => {
      const element = byId("host");
      const toaster = application.getControllerForElementAndIdentifier(element, "stimeo--toast");
      (toaster as ToastController).show(
        new CustomEvent("show", { detail: { message, type: "alert" } }),
      );
    };
    const heard: string[] = [];
    const hear = (event: Event) => {
      const { reason } = (event as CustomEvent<{ reason?: string }>).detail;
      heard.push([event.type.replace("stimeo--", ""), reason].filter(Boolean).join(" "));
    };
    const TYPES = ["toast:show", "toast:dismiss", "flash:show", "flash:dismiss"];
    beforeEach(() => {
      for (const type of TYPES) document.addEventListener(`stimeo--${type}`, hear);
    });
    afterEach(() => {
      for (const type of TYPES) document.removeEventListener(`stimeo--${type}`, hear);
      heard.length = 0;
    });

    describe.each(kinds)("$name", ({ name, controller, region, notice }) => {
      const identifier = `stimeo--${name}`;
      const brief = `data-${identifier}-duration-value="30"`;

      it.each([
        ["the visitor closed", "", "user", () => query("#a button").click()],
        ["had its time", brief, "timeout", () => delay(60)],
        [
          "made room for others",
          `data-${identifier}-max-value="1"`,
          "limit",
          () => byId("list").insertAdjacentHTML("beforeend", notice("b", "Sent")),
        ],
      ] as const)("does not show again one that %s", async (_, own, reason, act) => {
        await mount(region(notice("a"), own), identifier, controller);
        await act();
        await tick();
        expect(heard).toContain(`${name}:dismiss ${reason}`);
        heard.length = 0;
        const rest = reason === "limit" ? ["Sent"] : [];
        expect(shown()).toEqual(rest);

        const again = reason === "limit" ? notice("b", "Sent") : "";
        for (const _pass of [1, 2]) await morph(region(notice("a") + again, own), identifier);

        expect(shown()).toEqual(rest);
        expect(heard).toEqual([]);
      });

      it("shows one that says something else, and one without an id", async () => {
        await mount(region(notice("a") + notice("")), identifier, controller);
        for (const button of byId("list").querySelectorAll("button")) button.click();
        await tick();
        expect(shown()).toEqual([]);

        await morph(region(notice("a", "Deleted") + notice("")), identifier);

        expect(shown()).toEqual(["Deleted", "Saved"]);
      });
    });

    it("remembers a toast of the server's that left, and none it made", async () => {
      const own = 'data-stimeo--toast-duration-value="0"';
      await mount(toasts(toast("a"), own), "stimeo--toast", ToastController);
      show("Sent");
      const [served, made] = [...byId("list").children];
      const toaster = application.getControllerForElementAndIdentifier(
        byId("host"),
        "stimeo--toast",
      ) as ToastController;

      toaster.dismiss(made as HTMLElement);
      expect(shown()).toEqual(["Saved"]);
      expect(rememberedAt(byId("list"))).toBe(0);

      toaster.dismiss(served as HTMLElement);
      expect(shown()).toEqual([]);
      expect(rememberedAt(byId("list"))).toBe(1);
    });

    /** Every notice takes a moment to leave. */
    const fadesOut = () => {
      vi.spyOn(window, "getComputedStyle").mockReturnValue({
        transitionDuration: "0.04s",
        transitionDelay: "0s",
        transitionProperty: "opacity",
      } as CSSStyleDeclaration);
    };

    it("does not show a toast again that the page was left in the middle of closing", async () => {
      await mount(toasts(toast("a")), "stimeo--toast", ToastController);
      fadesOut();
      query("#a button").click();
      expect(shown()).toEqual(["Saved"]);

      application = await restoreFromCache(application, (restored) =>
        restored.register("stimeo--toast", ToastController),
      );
      expect(shown()).toEqual([]);
      await morph(toasts(toast("a")), "stimeo--toast");

      expect(shown()).toEqual([]);
    });

    describe("toast the page made itself", () => {
      const start = async (own = "") => {
        await mount(toasts("", own), "stimeo--toast", ToastController);
        show("Copied");
        await tick();
        heard.length = 0;
        return byId("list").children[0] as HTMLElement;
      };

      it("stays until its time is over, and goes then", async () => {
        const made = await start('data-stimeo--toast-duration-value="600"');

        for (const _ of [1, 2]) {
          await morph(toasts("", 'data-stimeo--toast-duration-value="600"'), "stimeo--toast");
        }

        expect([...byId("list").children]).toEqual([made]);
        expect(made.getAttribute("data-state")).toBeTruthy();
        expect(heard).toEqual([]);

        await vi.waitFor(() => expect(shown()).toEqual([]), { timeout: 3000 });
        expect(heard).toEqual(["toast:dismiss timeout"]);
      });

      it("stands beside what the server renders", async () => {
        const roomy = 'data-stimeo--toast-max-value="0"';
        const made = await start(roomy);
        show("Pasted");
        await tick();

        await morph(toasts(toast("a") + toast("b", "Sent"), roomy), "stimeo--toast");

        expect(shown().sort()).toEqual(["Copied", "Pasted", "Saved", "Sent"]);
        expect(byId("list").contains(made)).toBe(true);
      });

      it("keeps the id its template gives it, for the server to answer to", async () => {
        const page = (items = "") =>
          toasts(items).replace(/(<template[^>]*>\s*<li)/, '$1 id="only"');
        await mount(page(), "stimeo--toast", ToastController);
        show("Copied");
        await tick();
        expect(byId("list").children[0]?.id).toBe("only");

        await morph(page(toast("only", "Copied for all")), "stimeo--toast");

        expect(shown()).toEqual(["Copied for all"]);
      });

      const boxed = (box: string, page = toasts()) =>
        page.replace(/<ol.*<\/ol>/s, (list) => `<section id="${box}">${list}</section>`);

      it("stays in a list that the server puts into another container", async () => {
        await mount(boxed("one"), "stimeo--toast", ToastController);
        show("Copied");
        await tick();
        const [made] = byId("list").children;

        await morph(boxed("two"), "stimeo--toast");

        expect(byId("two").contains(byId("list"))).toBe(true);
        expect([...byId("list").children]).toEqual([made]);
      });

      it("goes with a list the server replaces along with its container", async () => {
        const brief = 'data-stimeo--toast-duration-value="600"';
        await mount(boxed("one", toasts("", brief)), "stimeo--toast", ToastController);
        show("Copied");
        await tick();
        heard.length = 0;

        await morph(
          boxed("two", toasts("", brief)).replace('id="list"', 'id="next"'),
          "stimeo--toast",
        );
        show("Pasted");
        await tick();

        expect(byId("next").textContent?.trim()).toBe("Pasted");
        await vi.waitFor(() => expect(byId("next").children).toHaveLength(0), { timeout: 3000 });
        expect(heard).toEqual(["toast:show", "toast:dismiss timeout"]);
      });

      it("finishes its exit", async () => {
        const made = await start();
        fadesOut();
        const instance = application.getControllerForElementAndIdentifier(
          byId("host"),
          "stimeo--toast",
        ) as ToastController;
        instance.dismiss(made);
        expect(made.getAttribute("data-state")).toBe("leaving");

        await morph(toasts(), "stimeo--toast");
        expect(made.isConnected).toBe(true);

        await delay(80);
        expect(made.isConnected).toBe(false);
        expect(heard).toEqual(["toast:dismiss api"]);
      });

      it.each([
        ["the controller is unloaded", () => application.unload("stimeo--toast"), toasts()],
        ["the server drops the list", () => {}, '<div id="host" HOST></div>'],
        ["the server renders a plain list", () => {}, toasts().replace("HOST", "")],
        [
          "the list shows no toasts any more",
          () => {},
          toasts().replace('data-stimeo--toast-target="list"', ""),
        ],
      ])("goes once %s", async (_, act, page) => {
        const made = await start();
        act();
        await tick();

        await morph(page, "stimeo--toast");

        expect(made.isConnected).toBe(false);
      });
    });
  });

  it("hides the recovery banner of an element that moved when its time is over", async () => {
    const page = network({ autoHide: 40 });
    await mount(
      `${page}<div id="second"></div>`,
      "stimeo--network-status",
      NetworkStatusController,
    );
    connection(false);
    connection(true);

    await morph(`<div id="second">${page}</div>`, "stimeo--network-status");
    expect(byId("second").contains(byId("host"))).toBe(true);
    expect(read("online", "hidden")).toEqual([null]);

    await delay(60);
    expect(read("online", "hidden")).toEqual([""]);
  });

  it("moves focus out of the offline banner that goes once the browser is back", async () => {
    const page = network().replace("Offline", '<button id="retry">Retry</button>');
    await mount(
      `${page}<button id="after">Next</button>`,
      "stimeo--network-status",
      NetworkStatusController,
    );
    connection(false);
    byId("retry").focus();

    connection(true);

    expect(document.activeElement).toBe(byId("after"));
  });

  // The parts of the shared scenes above answer for this there.
  describe("in the container of the next item, with the same ids in it", () => {
    const host = () => query("#page [data-controller]");
    const heard = (type: string, detail: object, target = host()) =>
      void target.dispatchEvent(new CustomEvent(type, { bubbles: true, detail }));
    const field = '<input id="title" name="title" value="Plan">';
    const type = () => {
      (byId("title") as HTMLInputElement).value = "Mine";
      heard("input", {}, byId("title"));
    };
    const sends = (target: HTMLElement) => {
      const detail = { fetchOptions: { headers: {} }, url: new URL("http://localhost/") };
      heard("turbo:before-fetch-request", detail, target);
    };
    const announce = () => heard("stimeo--announcer:announce", { message: "Saved" });
    const links = [1, 2].map(
      (place) =>
        `<a id="link${place}" href="#part${place}" data-stimeo--scrollspy-target="link"
            data-action="stimeo--scrollspy#scrollTo">${place}</a>
         <section id="part${place}">${place}</section>`,
    );

    it.each<[string, ControllerConstructor, string, () => void]>([
      ["dirty-form", DirtyFormController, `<fieldset HOST>${field}</fieldset>`, type],
      [
        "persist",
        PersistController,
        `<div HOST data-stimeo--persist-key-value="KEY">${field}</div>`,
        type,
      ],
      [
        "count-up",
        CountUpController,
        `<p HOST data-stimeo--count-up-duration-value="60000"
            data-action="start->stimeo--count-up#start">1,200<small id="unit"> users</small></p>`,
        () => heard("start", {}),
      ],
      [
        "scrollspy",
        ScrollspyController,
        `<nav HOST data-stimeo--scrollspy-focus-section-value="true">${links.join("")}</nav>`,
        () => {
          reportEntry({ target: byId("part2"), isIntersecting: true });
          byId("link2").click();
          // The section has an `id`, so it would take its focus along, and its `tabindex` with it.
          byId("part2").blur();
        },
      ],
      [
        "highlight",
        HighlightController,
        '<ul HOST data-stimeo--highlight-observe-value="true"><li id="row">Row</li></ul>',
        () => host().replaceChildren(byId("row").cloneNode(true)),
      ],
      ["announcer", AnnouncerController, "<div HOST></div>", announce],
      [
        "announcer",
        AnnouncerController,
        `<div HOST><p id="region" aria-live="polite"
                     data-stimeo--announcer-target="polite"></p></div>`,
        announce,
      ],
      [
        "toast",
        ToastController,
        `<div HOST data-action="show->stimeo--toast#show">
           <ol id="list" data-stimeo--toast-target="list"></ol>
           <template data-stimeo--toast-target="template">
             <li data-stimeo--toast-target="item"><span data-toast-slot="message"></span></li>
           </template>
         </div>`,
        () => heard("show", { message: "Saved" }),
      ],
      [
        "empty-state",
        EmptyStateController,
        `<div HOST>
           <ul id="rows" data-stimeo--empty-state-target="list"><li id="row">Row</li></ul>
           <p id="none" data-stimeo--empty-state-target="empty" hidden>None</p>
         </div>`,
        () => byId("row").remove(),
      ],
      [
        "submit-once",
        SubmitOnceController,
        `<form HOST data-action="save->stimeo--submit-once#start">
           <button id="save" type="submit">Save</button></form>`,
        () => heard("save", {}),
      ],
      [
        "frame-loading",
        FrameLoadingController,
        `<div HOST><turbo-frame id="panel">
           <p id="bones" data-stimeo--frame-loading-target="skeleton" hidden></p>
           <p id="body" data-stimeo--frame-loading-target="content">Body</p>
         </turbo-frame></div>`,
        () => sends(byId("panel")),
      ],
      [
        "auto-submit",
        AutoSubmitController,
        '<div HOST><form id="find" data-stimeo--auto-submit-target="form"></form></div>',
        () => sends(byId("find")),
      ],
      [
        "auto-submit",
        AutoSubmitController,
        `<div HOST data-action="change->stimeo--auto-submit#submit">
           <form id="find" data-stimeo--auto-submit-target="form"></form></div>`,
        () => heard("change", {}),
      ],
    ])("starts over: %s %#", async (name, controller, html, act) => {
      const identifier = `stimeo--${name}`;
      const page = (key: string) => `<section id="${key}">${html.replace("KEY", key)}</section>`;
      const shows = () => [
        byId("page").innerHTML.replace(/stimeo--announcer-\d+/g, "stimeo--announcer"),
        ...[...document.querySelectorAll("input")].map(({ value }) => value),
        document.activeElement?.id,
      ];
      await mount(page("next"), identifier, controller);
      const fresh = shows();
      disconnectAndStopApplication(application);
      await mount(page("item"), identifier, controller);
      const before = shows();
      act();
      await delay(5);
      expect(shows()).not.toEqual(before);
      const reconciled = vi.fn();
      document.addEventListener(`${identifier}:reconcile`, reconciled, { once: true });

      await morph(page("next"), identifier);

      expect(shows()).toEqual(fresh);
      expect(reconciled).not.toHaveBeenCalled();
      localStorage.clear();
    });
  });

  it("leaves the button of a live counter shut until the counter of the next item hears", async () => {
    const page = (item: string) =>
      `<section id="${item}">
        <div HOST data-stimeo--live-counter-channel-value="LikesChannel">
          <button id="like" data-stimeo--live-counter-target="trigger">Like</button>
        </div>
      </section>`;
    await mount(page("one"), "stimeo--live-counter", LiveCounterController);
    const button = byId("like") as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    await morph(page("two"), "stimeo--live-counter");

    expect(byId("two").contains(button)).toBe(true);
    expect(button.disabled).toBe(true);
    query("[data-controller]").removeAttribute("data-controller");
    await tick();
    expect(button.disabled).toBe(false);
  });

  it("moves focus out of the content of a skeleton before a morph's phase hides it", async () => {
    const page = (state: string, content: string, bones: string) =>
      skeleton(state, { content, bones }).replace("Results", '<button id="in">Open</button>');
    const after = '<button id="after">Next</button>';
    await mount(
      page('data-state="ready"', "", "hidden") + after,
      "stimeo--skeleton",
      SkeletonController,
    );
    byId("in").focus();

    await morph(page('data-state="loading"', "", "hidden") + after, "stimeo--skeleton");

    expect(byId("content").hidden).toBe(true);
    expect(document.activeElement).toBe(byId("after"));
  });
});
