import { Application, type Controller } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setCableConsumer } from "../src/cable/consumer";
import { PresenceController } from "../src/cable/presence_controller";
import type { ConfirmController } from "../src/controllers/confirm_controller";
import type { DialogController } from "../src/controllers/dialog_controller";
import type { TransitionController } from "../src/controllers/transition_controller";
import { registerStimeo } from "../src/index";
import { isLeaving } from "../src/utils/retreat_focus";
import { StylePropertyLease } from "../src/utils/style_property_lease";
import { listens, says } from "./helpers/cable";
import { describeContainerTakeover } from "./helpers/container_takeover";
import { expectNothingLeftBy, withheld } from "./helpers/cut_in_connect";
import { byId } from "./helpers/dom";
import { KINDS } from "./helpers/escape_kinds";
import { keyEvent, press, typeKey } from "./helpers/keyboard";
import { leaseHost } from "./helpers/lease_host";
import {
  askToOpen,
  at,
  chipField,
  chipOptions,
  chipState,
  controllersTakingContentAway,
  expectModal,
  expectPageOperable,
  gone,
  INNER_DIALOG,
  OUTSIDE,
  onClosingIn,
  type PlaceCase,
  recordDialog,
  removeButton,
  rowsOf,
  rowTemplate,
} from "./helpers/modal_places";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { withoutAttribute } from "./helpers/target_gap";
import { delay, tick } from "./helpers/timing";

/*
 * Every component that takes content of the page away closes the modals open inside it first,
 * and no modal opens inside content that is away. `PLACES` holds one row per way a component
 * does it, and `NO_PLACE` names every other component that writes `hidden` or removes an
 * element, with what it takes; a component on neither list fails the first test.
 */

/** What the components without a row hide or remove: nothing that can hold an open modal. */
const NO_PLACE: Record<string, string> = {
  announcer: "the live regions it made itself",
  avatar: "an image and its text fallback",
  "count-up": "the text of a number",
  editable: "the display button and the input themselves",
  "form-field": "the text of an error",
  "frame-loading": "the skeleton and overlay shown for the length of a load",
  listbox: "options, which hold text alone",
  otp: "the text of an error",
  "overflow-menu": "the More wrapper once it holds no item, and items that are buttons",
  "password-reveal": "the label pair inside the toggle button",
  "preview-guard": "content on a page Turbo has just shown as a preview, with every modal closed",
  "read-more": "the trigger button and the label pair inside it",
  spinner: "the indicator",
  "submit-once": "the label pair inside the submit button",
  tooltip: "a description, which holds no control",
};

let application: Application;

const control = <T extends Controller>(id: string, identifier: string): T => {
  const found = application.getControllerForElementAndIdentifier(byId(id), `stimeo--${identifier}`);
  if (!found) throw new Error(`No ${identifier} on #${id}`);
  return found as T;
};

/** Calls a public action the way a script on the page does. */
const call = (identifier: string, method: string, ...args: unknown[]): unknown =>
  control<Controller & Record<string, (...values: unknown[]) => unknown>>("root", identifier)[
    method
  ]?.(...args);

/** An item the empty-state cases count. */
const ITEM = '<p class="item">Item</p>';

/** Checks a box the way a script on the page does, which reports nothing. */
const check = (id: string): void => {
  (byId(id) as HTMLInputElement).checked = true;
};

const uncheck = (id: string): void => {
  (byId(id) as HTMLInputElement).checked = false;
  byId(id).dispatchEvent(new Event("change", { bubbles: true }));
};

const type = (id: string, value: string): void => {
  (byId(id) as HTMLInputElement).value = value;
  byId(id).dispatchEvent(new InputEvent("input", { bubbles: true }));
};

const disclosure = (identifier: string, target: string): PlaceCase => ({
  html: (inside) => `
    <div id="root" data-controller="stimeo--${identifier}">
      <button type="button" ${at(identifier, "trigger")}>Trigger</button>
      <div id="place" ${at(identifier, target)} hidden>${inside}</div>
    </div>`,
  show: () => call(identifier, "open"),
  leave: () => call(identifier, "close"),
});

const modal = (identifier: string, leave: string, extra = ""): PlaceCase => ({
  html: (inside) => `
    <div id="root" data-controller="stimeo--${identifier}">
      <div id="place" role="dialog" aria-modal="true" aria-label="Outer"
           ${at(identifier, "dialog")} hidden>${extra}${inside}</div>
    </div>`,
  show: () => call(identifier, "open"),
  leave: () => call(identifier, leave),
});

const emptyRegion = (identifier: string): PlaceCase => ({
  html: (inside) => `
    <div id="root" data-controller="stimeo--${identifier}">
      <input id="query" role="combobox" aria-expanded="false" aria-controls="list"
             aria-label="Fruit" ${at(identifier, "input")}
             data-action="input->stimeo--${identifier}#filter
                          keydown->stimeo--${identifier}#onKeydown">
      <ul id="list" role="listbox" aria-label="Fruit" ${at(identifier, "list")} hidden>
        <li id="apple" role="option" data-value="apple" ${at(identifier, "option")}>Apple</li>
      </ul>
      <div id="place" ${at(identifier, "empty")} hidden>${inside}</div>
    </div>`,
  show: () => type("query", "zzz"),
  leave: () => type("query", "app"),
});

/** A roster with one peer, whose row is the place. */
const roster = (leave: () => unknown): PlaceCase => ({
  html: (inside) => {
    listens();
    return `
      <div id="root" data-controller="stimeo--presence" data-stimeo--presence-channel-value="Room">
        <div id="roster" ${at("presence", "list")}></div>
        <template ${at("presence", "template")}>
          <div id="place"><span data-presence-name></span>${inside}</div>
        </template>
      </div>`;
  },
  show: async () => {
    says({ id: "peer", name: "Peer" })();
    await tick();
  },
  leave,
});

/** Moves the client the roster belongs to. */
const setPresence = async (value: string, to: string): Promise<void> => {
  byId("root").setAttribute(`data-stimeo--presence-${value}-value`, to);
  await tick();
};

/** A chip of the one option, selected as the page is served. */
const chipOfOption = (leave: () => unknown): PlaceCase => ({
  html: (inside) => chipField("multi-select", chipOptions("multi-select", ["apple"]), inside),
  leave,
});

/** Reports one step of an upload the way ActiveStorage does. */
const upload = (step: string, id = 1): boolean =>
  document.dispatchEvent(
    new CustomEvent(`direct-upload:${step}`, { detail: { id, file: { name: `${id}.txt` } } }),
  );

const uploadRow = (inside: string): string => `
  <div id="root" data-controller="stimeo--direct-upload"
       data-stimeo--direct-upload-remove-on-done-value="true">
    <div id="list" ${at("direct-upload", "list")}></div>
    <template ${at("direct-upload", "row")}>
      <div id="place"><span data-field="name"></span>${inside}</div></template>
  </div>`;

/** Completes the upload and lets the delay of its row's removal pass. */
const finishUpload = (): void => {
  vi.useFakeTimers();
  upload("end");
  vi.advanceTimersByTime(4000);
  vi.useRealTimers();
};

/** Chooses files in the dropzone. */
const choose = (...names: string[]): void => {
  const transfer = new DataTransfer();
  for (const name of names) transfer.items.add(new File(["x"], name));
  (byId("files") as HTMLInputElement).files = transfer.files;
  call("file-dropzone", "onChange");
};

const sidebar = (inside: string): string => `
  <div id="root" data-controller="stimeo--sidebar">
    <button type="button" id="trigger" ${at("sidebar", "trigger")}>Menu</button>
    <div id="place" ${at("sidebar", "panel")}>${inside}</div>
  </div>`;

/** The viewport the media queries of the sidebar answer for. */
let narrow = false;
const mediaListeners = new Set<(event: { matches: boolean }) => void>();
const setNarrow = (value: boolean): void => {
  narrow = value;
  for (const listener of [...mediaListeners]) listener({ matches: !value });
};

const PLACES: Record<string, PlaceCase> = {
  accordion: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--accordion">
        <h3><button type="button" id="header" aria-expanded="true" aria-controls="place"
                    ${at("accordion", "trigger")}>Header</button></h3>
        <div id="place" ${at("accordion", "panel")}>${inside}</div>
      </div>`,
    leave: () => call("accordion", "toggle", byId("header")),
  },
  "accordion, opened": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--accordion">
        <h3><button type="button" id="header" aria-expanded="false" aria-controls="place"
                    ${at("accordion", "trigger")}>Header</button></h3>
        <div id="place" ${at("accordion", "panel")} hidden>${inside}</div>
      </div>`,
    show: () => call("accordion", "toggle", byId("header")),
    leave: () => call("accordion", "toggle", byId("header")),
  },
  "accordion, all closed": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--accordion">
        <h3><button type="button" aria-expanded="true" aria-controls="place"
                    ${at("accordion", "trigger")}>Header</button></h3>
        <div id="place" ${at("accordion", "panel")}>${inside}</div>
      </div>`,
    leave: () => call("accordion", "collapseAll"),
  },
  "alert-dialog": modal("alert-dialog", "cancel"),
  "alert-dialog, confirmed": modal("alert-dialog", "confirm"),
  breadcrumb: {
    html: (inside) => `
      <nav id="root" data-controller="stimeo--breadcrumb" aria-label="Breadcrumb">
        <ol id="trail" ${at("breadcrumb", "list")}>
          <li hidden ${at("breadcrumb", "ellipsis")}>
            <button type="button" aria-expanded="false" aria-label="Show full path"
                    ${at("breadcrumb", "trigger")}>…</button></li>
          <li id="place" ${at("breadcrumb", "collapsible")}>${inside}</li>
        </ol>
      </nav>`,
    leave: () => {
      Object.defineProperty(byId("trail"), "scrollWidth", { configurable: true, value: 900 });
      Object.defineProperty(byId("trail"), "clientWidth", { configurable: true, value: 300 });
      return call("breadcrumb", "update");
    },
  },
  "breadcrumb, by its button": {
    html: (inside) => PLACES.breadcrumb?.html(inside) ?? "",
    show: () => {
      PLACES.breadcrumb?.leave();
      call("breadcrumb", "toggle");
    },
    leave: () => call("breadcrumb", "toggle"),
  },
  "bulk-select": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--bulk-select">
        <input type="checkbox" id="row" aria-label="Row" checked ${at("bulk-select", "item")}>
        <div id="place" ${at("bulk-select", "bar")}>${inside}</div>
      </div>`,
    leave: () => uncheck("row"),
  },
  carousel: {
    html: (inside) => `
      <section id="root" data-controller="stimeo--carousel" aria-label="Slides">
        <div id="place" role="group" aria-label="1" ${at("carousel", "slide")}>${inside}</div>
        <div role="group" aria-label="2" ${at("carousel", "slide")}>Second</div>
      </section>`,
    leave: () => call("carousel", "next"),
  },
  collapsible: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--collapsible">
        <button type="button" aria-expanded="true" ${at("collapsible", "trigger")}>T</button>
        <div id="place" data-state="open" ${at("collapsible", "content")}>${inside}</div>
      </div>`,
    leave: () => call("collapsible", "toggle"),
  },
  "collapsible, during its transition": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--collapsible">
        <button type="button" aria-expanded="true" ${at("collapsible", "trigger")}>T</button>
        <div id="place" data-state="open" style="transition-property: opacity;
             transition-duration: 60s" ${at("collapsible", "content")}>${inside}</div>
      </div>`,
    leave: () => call("collapsible", "toggle"),
  },
  combobox: emptyRegion("combobox"),
  "command-palette": modal(
    "command-palette",
    "close",
    `<input aria-label="Command" ${at("command-palette", "input")}>`,
  ),
  "command-palette, its empty region": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--command-palette">
        <div role="dialog" aria-modal="true" aria-label="Commands"
             ${at("command-palette", "dialog")} hidden>
          <input id="query" aria-label="Command" ${at("command-palette", "input")}
                 data-action="input->stimeo--command-palette#filter">
          <ul role="listbox" aria-label="Commands">
            <li role="option" ${at("command-palette", "option")}>Apple</li>
          </ul>
          <div id="place" ${at("command-palette", "empty")} hidden>${inside}</div>
        </div>
      </div>`,
    show: () => {
      call("command-palette", "open");
      type("query", "zzz");
    },
    leave: () => {
      type("query", "app");
      if (byId("modal").hidden) call("command-palette", "close");
    },
  },
  "conditional-fields": {
    html: (inside) => `
      <form id="root" data-controller="stimeo--conditional-fields">
        <input type="checkbox" id="more" aria-label="More" checked
               ${at("conditional-fields", "trigger")}>
        <div id="place" data-when-checked ${at("conditional-fields", "region")}>${inside}</div>
      </form>`,
    leave: () => uncheck("more"),
  },
  confirm: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--confirm">
        <button type="button" id="ask" data-action="stimeo--confirm#request">Delete</button>
        <div id="place" role="alertdialog" aria-modal="true" aria-label="Sure?"
             ${at("confirm", "dialog")} hidden>${inside}</div>
      </div>`,
    show: () => byId("ask").click(),
    leave: () => call("confirm", "cancel"),
  },
  "context-menu": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--context-menu">
        <div id="region" ${at("context-menu", "region")}
             data-action="contextmenu->stimeo--context-menu#open">Region</div>
        <div id="place" ${at("context-menu", "menu")} hidden>${inside}</div>
      </div>`,
    show: () => byId("region").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
    leave: () => byId("outside").click(),
  },
  dialog: modal("dialog", "close"),
  "direct-upload": {
    html: uploadRow,
    show: () => upload("initialize"),
    leave: finishUpload,
  },
  "direct-upload, its list replaced": {
    html: uploadRow,
    show: () => upload("initialize"),
    leave: async () => {
      byId("list").removeAttribute("data-stimeo--direct-upload-target");
      byId("root").insertAdjacentHTML("beforeend", `<div ${at("direct-upload", "list")}></div>`);
      await tick();
    },
  },
  dismissible: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide">
        <div id="place" ${at("dismissible", "root")}>${inside}</div>
      </div>`,
    leave: () => call("dismissible", "dismiss"),
  },
  "dismissible, removed": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--dismissible">
        <div id="place" ${at("dismissible", "root")}>${inside}</div>
      </div>`,
    leave: () => call("dismissible", "dismiss"),
  },
  "dismissible, on Escape": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--dismissible"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div id="place" ${at("dismissible", "root")}>${inside}</div>
      </div>`,
    leave: () => call("dismissible", "dismiss"),
  },
  drawer: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--drawer">
        <div ${at("drawer", "overlay")} hidden>
          <div id="place" role="dialog" aria-label="Outer" ${at("drawer", "panel")} hidden>
            ${inside}</div>
        </div>
      </div>`,
    show: () => call("drawer", "open"),
    leave: () => call("drawer", "close"),
  },
  "drawer, its overlay": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--drawer">
        <div id="place" ${at("drawer", "overlay")} hidden>
          <div role="dialog" aria-label="Outer" ${at("drawer", "panel")} hidden>
            <button type="button">Inside</button></div>
          ${inside}
        </div>
      </div>`,
    show: () => call("drawer", "open"),
    leave: () => call("drawer", "close"),
  },
  dropdown: disclosure("dropdown", "menu"),
  "empty-state": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--empty-state">
        <ul id="list" ${at("empty-state", "list")}></ul>
        <div id="place" ${at("empty-state", "empty")}>${inside}</div>
      </div>`,
    leave: async () => {
      byId("list").append(document.createElement("li"));
      await tick();
    },
  },
  "empty-state, its list": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--empty-state"
           data-stimeo--empty-state-item-selector-value=".item">
        <div id="place" ${at("empty-state", "list")}>
          <p class="item" id="only">Item</p><div>${inside}</div>
        </div>
      </div>`,
    leave: async () => {
      document.getElementById("only")?.remove();
      await tick();
    },
  },
  "file-dropzone": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--file-dropzone">
        <div ${at("file-dropzone", "zone")}>
          <button type="button" id="choose" ${at("file-dropzone", "trigger")}>Choose</button>
          <input type="file" id="files" multiple aria-label="Files"
                 ${at("file-dropzone", "input")}>
        </div>
        <div ${at("file-dropzone", "list")}></div>
        ${rowTemplate("file-dropzone", "item", "name", inside)}
      </div>`,
    show: () => choose("a.txt"),
    leave: () => byId("remove").click(),
  },
  filter: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--filter">
        <button type="button" id="token" aria-pressed="false" data-value="a"
                ${at("filter", "control")}>A</button>
        <div id="place" data-stimeo--filter-tokens="b" ${at("filter", "item")}>${inside}</div>
      </div>`,
    leave: () => {
      byId("token").setAttribute("aria-pressed", "true");
      return call("filter", "apply");
    },
  },
  "filter, a group": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--filter">
        <button type="button" id="token" aria-pressed="false" data-value="a"
                ${at("filter", "control")}>A</button>
        <div id="place" ${at("filter", "group")}>
          <div data-stimeo--filter-tokens="b" ${at("filter", "item")}>B</div>${inside}
        </div>
      </div>`,
    leave: () => {
      byId("token").setAttribute("aria-pressed", "true");
      return call("filter", "apply");
    },
  },
  "filter, its empty element": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--filter">
        <button type="button" id="token" aria-pressed="true" data-value="a"
                ${at("filter", "control")}>A</button>
        <div data-stimeo--filter-tokens="b" ${at("filter", "item")}>B</div>
        <div id="place" ${at("filter", "empty")}>${inside}</div>
      </div>`,
    leave: () => {
      byId("token").setAttribute("aria-pressed", "false");
      return call("filter", "apply");
    },
  },
  flash: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--flash" data-stimeo--flash-duration-value="0">
        <div ${at("flash", "region")}>
          <div id="place" ${at("flash", "message")}>${inside}</div>
        </div>
      </div>`,
    leave: () => call("flash", "dismiss", byId("place")),
  },
  "flash, during its transition": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--flash" data-stimeo--flash-duration-value="0">
        <div ${at("flash", "region")}>
          <div id="place" style="transition-duration: 60s" ${at("flash", "message")}>
            ${inside}</div>
        </div>
      </div>`,
    leave: () => call("flash", "dismiss", byId("place")),
  },
  "hover-card": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--hover-card"
           data-stimeo--hover-card-open-delay-value="0"
           data-stimeo--hover-card-close-on-scroll-value="true">
        <button type="button" ${at("hover-card", "trigger")}>Trigger</button>
        <div id="place" ${at("hover-card", "card")} hidden>${inside}</div>
      </div>`,
    show: async () => {
      call("hover-card", "open");
      await delay(5);
    },
    leave: () => window.dispatchEvent(new Event("scroll")),
  },
  idle: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--idle" data-stimeo--idle-timeout-value="5"
           data-stimeo--idle-prompt-before-value="0"
           data-stimeo--idle-resume-on-activity-value="false">
        <div id="place" ${at("idle", "idle")} hidden>${inside}</div>
      </div>`,
    show: () => delay(30),
    leave: () => call("idle", "resume"),
  },
  menu: disclosure("menu", "menu"),
  menubar: {
    html: (inside) => `
      <div id="root" role="menubar" aria-label="Bar" data-controller="stimeo--menubar">
        <button type="button" role="menuitem" id="top" aria-haspopup="menu"
                aria-expanded="false" aria-controls="place" ${at("menubar", "top")}
                data-action="stimeo--menubar#toggle">File</button>
        <div id="place" ${at("menubar", "menu")} hidden>${inside}</div>
      </div>`,
    show: () => byId("top").click(),
    leave: () => byId("outside").click(),
  },
  "menubar, its top taken off the page": {
    html: (inside) => PLACES.menubar?.html(inside) ?? "",
    show: () => PLACES.menubar?.show?.(),
    leave: async () => {
      document.getElementById("top")?.remove();
      await tick();
    },
  },
  "multi-select": emptyRegion("multi-select"),
  "multi-select, a chip": chipOfOption(() => byId("remove").click()),
  "multi-select, the chip of an option toggled off": chipOfOption(() =>
    call("multi-select", "toggleOption", byId("apple")),
  ),
  "multi-select, the chip of an option a page morph deselects": chipOfOption(async () => {
    byId("apple").setAttribute("aria-selected", "false");
    byId("root").dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    await tick();
  }),
  "navigation-menu": {
    html: (inside) => `
      <nav id="root" data-controller="stimeo--navigation-menu" aria-label="Main">
        <button type="button" id="top" aria-expanded="false" aria-controls="place"
                ${at("navigation-menu", "trigger")}>Products</button>
        <div id="place" ${at("navigation-menu", "panel")} hidden>${inside}</div>
      </nav>`,
    show: () => call("navigation-menu", "toggle", byId("top")),
    leave: () => call("navigation-menu", "toggle", byId("top")),
  },
  "nested-form": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--nested-form">
        <div ${at("nested-form", "list")}>
          <fieldset id="place">
            <input type="hidden" value="" ${at("nested-form", "destroyFlag")}>
            ${inside}
            <button type="button" id="remove" ${at("nested-form", "remove")}>Remove</button>
          </fieldset>
        </div>
        <template ${at("nested-form", "template")}><fieldset></fieldset></template>
      </div>`,
    leave: () => byId("remove").click(),
  },
  "nested-form, a row already destroyed": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--nested-form">
        <div ${at("nested-form", "list")}>
          <fieldset id="place">
            <input type="hidden" value="1" ${at("nested-form", "destroyFlag")}>
            ${inside}
            <button type="button" id="remove" ${at("nested-form", "remove")}>Remove</button>
          </fieldset>
        </div>
        <template ${at("nested-form", "template")}><fieldset></fieldset></template>
      </div>`,
    leave: () => byId("remove").click(),
  },
  "network-status": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--network-status">
        <div id="place" ${at("network-status", "offline")} hidden>${inside}</div>
      </div>`,
    show: () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      window.dispatchEvent(new Event("offline"));
    },
    leave: () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
      window.dispatchEvent(new Event("online"));
    },
  },
  "network-status, back online": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--network-status">
        <div id="place" ${at("network-status", "online")} hidden>${inside}</div>
      </div>`,
    show: () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      window.dispatchEvent(new Event("offline"));
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
      window.dispatchEvent(new Event("online"));
    },
    leave: () => {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      window.dispatchEvent(new Event("offline"));
    },
  },
  optimistic: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--optimistic">
        <div id="place" ${at("optimistic", "hide")}>${inside}</div>
      </div>`,
    leave: () => byId("root").dispatchEvent(new CustomEvent("turbo:submit-start")),
  },
  "optimistic, rolled back": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--optimistic">
        <div id="place" ${at("optimistic", "show")} hidden>${inside}</div>
      </div>`,
    show: () => byId("root").dispatchEvent(new CustomEvent("turbo:submit-start")),
    leave: () =>
      byId("root").dispatchEvent(
        new CustomEvent("turbo:submit-end", { detail: { success: false } }),
      ),
  },
  popover: disclosure("popover", "panel"),
  "portal, its content replaced": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--portal" data-stimeo--portal-restore-value="false">
        <div id="place" ${at("portal", "content")}>${inside}</div>
      </div>`,
    leave: async () => {
      byId("root").insertAdjacentHTML("beforeend", `<div ${at("portal", "content")}></div>`);
      await tick();
    },
  },
  presence: roster(says({ id: "peer", leaving: true })),
  "presence, a peer that is this client now": roster(() => setPresence("id", "peer")),
  "presence, its list replaced": roster(async () => {
    byId("roster").insertAdjacentHTML("beforebegin", `<div ${at("presence", "list")}></div>`);
    await tick();
  }),
  "presence, moved to another channel": roster(() => setPresence("channel", "Other")),
  "reset-on-restore": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--reset-on-restore">
        <div id="place" data-reset-hidden>${inside}</div>
      </div>`,
    leave: () => call("reset-on-restore", "reset"),
  },
  "reset-on-restore, removed": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--reset-on-restore">
        <div id="place" data-reset-remove>${inside}</div>
      </div>`,
    leave: () => call("reset-on-restore", "reset"),
  },
  "scroll-visibility": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--scroll-visibility"
           data-stimeo--scroll-visibility-offset-value="100">
        <div id="place" ${at("scroll-visibility", "element")} hidden>${inside}</div>
      </div>`,
    show: () => scrollTo(500),
    leave: () => scrollTo(0),
  },
  sidebar: {
    html: sidebar,
    show: () => {
      setNarrow(true);
      call("sidebar", "open");
    },
    leave: () => call("sidebar", "close"),
  },
  "sidebar, turning into an overlay": { html: sidebar, leave: () => setNarrow(true) },
  skeleton: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--skeleton">
        <div aria-hidden="true" ${at("skeleton", "placeholder")}></div>
        <div id="place" ${at("skeleton", "content")}>${inside}</div>
      </div>`,
    show: () => call("skeleton", "ready"),
    leave: () => call("skeleton", "reset"),
  },
  "stick-to-bottom": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--stick-to-bottom">
        <ul id="log" ${at("stick-to-bottom", "content")}><li>1</li></ul>
        <div id="place" ${at("stick-to-bottom", "hasNew")} hidden>${inside}</div>
      </div>`,
    show: async () => {
      setGeometry(byId("root"), 1000, 200, 0);
      byId("root").dispatchEvent(new Event("scroll"));
      byId("log").append(document.createElement("li"));
      await delay(30);
    },
    leave: async () => {
      setGeometry(byId("root"), 1000, 200, 800);
      byId("root").dispatchEvent(new Event("scroll"));
      await delay(30);
    },
  },
  tabs: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--tabs">
        <div role="tablist" aria-label="Tabs">
          <button type="button" role="tab" ${at("tabs", "tab")}>1</button>
          <button type="button" role="tab" id="second" ${at("tabs", "tab")}>2</button>
        </div>
        <div id="place" role="tabpanel" ${at("tabs", "panel")}>${inside}</div>
        <div role="tabpanel" ${at("tabs", "panel")}>Second</div>
      </div>`,
    leave: () => call("tabs", "select", byId("second")),
  },
  "tags-input": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--tags-input">
        <div ${at("tags-input", "tags")}></div>
        <input id="query" aria-label="Tag" ${at("tags-input", "input")}
               data-action="keydown->stimeo--tags-input#onKeydown">
        ${rowTemplate("tags-input", "tag", "label", inside)}
      </div>`,
    show: () => {
      type("query", "a");
      typeKey(byId("query"), "Enter");
    },
    leave: () => byId("remove").click(),
  },
  toast: {
    html: (inside) => `
      <div id="root" data-controller="stimeo--toast">
        <ol ${at("toast", "list")}><li id="place" ${at("toast", "item")}>${inside}</li></ol>
      </div>`,
    leave: () => call("toast", "dismiss", byId("place")),
  },
  "toast, during its transition": {
    html: (inside) => `
      <div id="root" data-controller="stimeo--toast">
        <ol ${at("toast", "list")}>
          <li id="place" style="transition-duration: 60s" ${at("toast", "item")}>${inside}</li>
        </ol>
      </div>`,
    leave: () => call("toast", "dismiss", byId("place")),
  },
  transition: {
    html: (inside) => `<div id="place" data-controller="stimeo--transition">${inside}</div>`,
    leave: () => control<TransitionController>("place", "transition").leave(),
  },
  "tree-view": {
    html: (inside) => `
      <ul id="root" role="tree" aria-label="Tree" data-controller="stimeo--tree-view">
        <li id="branch" role="treeitem" aria-expanded="true" ${at("tree-view", "item")}>
          <span>Branch</span>
          <ul id="place" role="group" ${at("tree-view", "group")}>
            <li role="treeitem" ${at("tree-view", "item")}>${inside}</li>
          </ul>
        </li>
      </ul>`,
    leave: () => call("tree-view", "toggle", byId("branch")),
  },
  "tree-view, collapsed by a page morph": {
    html: (inside) => PLACES["tree-view"]?.html(inside) ?? "",
    leave: async () => {
      byId("branch").setAttribute("aria-expanded", "false");
      byId("branch").dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await tick();
    },
  },
};

/** What each place reports, once, as it goes; the others report nothing of their own then. */
const EVENTS: Record<string, readonly string[]> = {
  accordion: ["stimeo--accordion:close"],
  "accordion, opened": ["stimeo--accordion:close"],
  "accordion, all closed": ["stimeo--accordion:close"],
  "alert-dialog": ["stimeo--alert-dialog:cancel"],
  "alert-dialog, confirmed": ["stimeo--alert-dialog:confirm"],
  "breadcrumb, by its button": ["stimeo--breadcrumb:toggle"],
  "bulk-select": ["stimeo--bulk-select:change"],
  carousel: ["stimeo--carousel:change"],
  collapsible: ["stimeo--collapsible:close"],
  "collapsible, during its transition": ["stimeo--collapsible:close"],
  "conditional-fields": ["stimeo--conditional-fields:change"],
  confirm: ["stimeo--confirm:resolve"],
  "context-menu": ["stimeo--context-menu:close"],
  dialog: ["stimeo--dialog:close"],
  dismissible: ["stimeo--dismissible:dismiss"],
  "dismissible, removed": ["stimeo--dismissible:dismiss"],
  drawer: ["stimeo--drawer:close"],
  "drawer, its overlay": ["stimeo--drawer:close"],
  dropdown: ["stimeo--dropdown:close"],
  "empty-state": ["stimeo--empty-state:change"],
  "empty-state, its list": ["stimeo--empty-state:change"],
  "file-dropzone": ["stimeo--file-dropzone:change"],
  filter: ["stimeo--filter:change"],
  "filter, a group": ["stimeo--filter:change"],
  "filter, its empty element": ["stimeo--filter:change"],
  flash: ["stimeo--flash:dismiss"],
  "hover-card": ["stimeo--hover-card:close"],
  idle: ["stimeo--idle:active"],
  menu: ["stimeo--menu:close"],
  menubar: ["stimeo--menubar:close"],
  "multi-select, a chip": ["stimeo--multi-select:change"],
  "multi-select, the chip of an option toggled off": ["stimeo--multi-select:change"],
  "multi-select, the chip of an option a page morph deselects": ["stimeo--multi-select:reconcile"],
  "navigation-menu": ["stimeo--navigation-menu:close"],
  "nested-form": ["stimeo--nested-form:remove"],
  "network-status": ["stimeo--network-status:change"],
  "network-status, back online": ["stimeo--network-status:change"],
  "optimistic, rolled back": ["stimeo--optimistic:rollback"],
  popover: ["stimeo--popover:close"],
  "portal, its content replaced": ["stimeo--portal:unmount"],
  presence: ["stimeo--presence:change", "stimeo--presence:leave"],
  "reset-on-restore": ["stimeo--reset-on-restore:reset"],
  "reset-on-restore, removed": ["stimeo--reset-on-restore:reset"],
  "scroll-visibility": ["stimeo--scroll-visibility:change"],
  sidebar: ["stimeo--sidebar:close"],
  "sidebar, turning into an overlay": ["stimeo--sidebar:reconcile"],
  "stick-to-bottom": ["stimeo--stick-to-bottom:pin"],
  tabs: ["stimeo--tabs:change"],
  "tags-input": ["stimeo--tags-input:change"],
  toast: ["stimeo--toast:dismiss"],
  "tree-view": ["stimeo--tree-view:toggle"],
};

/**
 * Where focus in a place goes when the place is taken away: an id, or a target of the component.
 * From a place without a row here it goes to the next control on the page, `#outside`.
 */
const FOCUS_TO: Record<string, string> = {
  accordion: "header",
  "accordion, opened": "header",
  "accordion, all closed": "trigger",
  breadcrumb: "trigger",
  "breadcrumb, by its button": "trigger",
  collapsible: "trigger",
  "collapsible, during its transition": "trigger",
  combobox: "query",
  "command-palette, its empty region": "query",
  "conditional-fields": "more",
  "file-dropzone": "choose",
  "multi-select": "query",
  "multi-select, a chip": "query",
  "multi-select, the chip of an option toggled off": "query",
  "multi-select, the chip of an option a page morph deselects": "query",
  "navigation-menu": "top",
  "nested-form": "root",
  "nested-form, a row already destroyed": "root",
  "scroll-visibility": "root",
  sidebar: "trigger",
  "sidebar, turning into an overlay": "trigger",
  "stick-to-bottom": "root",
  tabs: "second",
  "tags-input": "query",
  "tree-view": "branch",
  "tree-view, collapsed by a page morph": "branch",
};

/** The places that go ahead of their focus, which moves on before the task ends. */
const FOCUS_FOLLOWS = [
  "breadcrumb",
  "breadcrumb, by its button",
  "nested-form",
  "nested-form, a row already destroyed",
  "tree-view",
];

/** The places whose component promises to leave focus alone when it takes them away, and why. */
const FOCUS_STAYS: Record<string, string> = {
  "alert-dialog": "focus goes back to the opener, and a script opened this one",
  "alert-dialog, confirmed": "as above",
  "bulk-select": "it goes to the select-all checkbox, which this one has not",
  "command-palette": "focus goes back to the opener, and a script opened this one",
  confirm: "as above",
  "context-menu": "a press outside takes focus along",
  dialog: "focus goes back to the opener, and a script opened this one",
  drawer: "as above",
  "drawer, its overlay": "as above",
  dropdown: "only Escape sends focus back to the trigger",
  "hover-card": "closing it leaves focus alone",
  menu: "only Escape and a chosen item send focus back to the trigger",
  menubar: "a press outside takes focus along",
  "menubar, its top taken off the page": "the page took the control it would go back to",
  popover: "only Escape sends focus back to the trigger",
};

/** The places whose element is the one target of its name, which the component holds. */
const HELD = [
  "alert-dialog",
  "alert-dialog, confirmed",
  "bulk-select",
  "collapsible",
  "collapsible, during its transition",
  "command-palette",
  "command-palette, its empty region",
  "confirm",
  "context-menu",
  "dialog",
  "dismissible",
  "dismissible, removed",
  "drawer",
  "drawer, its overlay",
  "dropdown",
  "empty-state",
  "empty-state, its list",
  "hover-card",
  "menu",
  "network-status",
  "network-status, back online",
  "popover",
  "scroll-visibility",
  "sidebar",
  "sidebar, turning into an overlay",
  "skeleton",
];

/** The places Escape takes away once no modal is open inside them. */
const ON_ESCAPE = [
  "alert-dialog",
  "alert-dialog, confirmed",
  "command-palette",
  "command-palette, its empty region",
  "confirm",
  "context-menu",
  "dialog",
  "dismissible, on Escape",
  "drawer",
  "drawer, its overlay",
  "dropdown",
  "hover-card",
  "menu",
  "menubar",
  "menubar, its top taken off the page",
  "navigation-menu",
  "popover",
  "sidebar",
  "toast",
  "toast, during its transition",
];

/** What opens over a place, and closes for a press of its own. */
const LAYERS = KINDS.filter(({ kind }) => kind !== "toast" && kind !== "dismissible");

/** Presses Escape where focus is; `repeat` is what a held key sends after that. */
const pressEscape = (repeat = false) =>
  typeKey(document.activeElement ?? document.body, "Escape", { repeat });

/** Those of {@link HELD} that stay on screen behind another target of their name. */
const STAYS_BEHIND = [
  "dismissible",
  "dismissible, removed",
  "scroll-visibility",
  "sidebar, turning into an overlay",
];

/** Those of {@link HELD} that go only once an observer or a frame has told the component. */
const GOES_LATER = ["empty-state", "empty-state, its list", "scroll-visibility"];

/** What a component does to a place that stays on screen. */
const TOUCHED: Record<string, () => unknown> = {
  "bulk-select": () => {
    byId("row").insertAdjacentHTML(
      "afterend",
      `<input type="checkbox" checked ${at("bulk-select", "item")}>`,
    );
  },
  "network-status": () => {
    byId("root").insertAdjacentHTML("beforeend", `<p ${at("network-status", "online")}></p>`);
  },
};

const placeEvents = (name: string): readonly string[] => EVENTS[name] ?? [];

/** Aborted after each test: takes the listeners a test put on the document. */
let listening = new AbortController();

/** Calls `heard` for each report the place itself makes, those of what is inside it left out. */
const onPlaceEvent = (name: string, heard: (type: string) => void): void => {
  const inner = byId("opener").parentElement;
  const layer = document.getElementById("in-overlay")?.closest("[data-controller]") ?? null;
  for (const type of placeEvents(name)) {
    const hear = (event: Event) => event.target !== inner && event.target !== layer && heard(type);
    document.addEventListener(type, hear, { signal: listening.signal });
  }
};

const setGeometry = (
  element: HTMLElement,
  scrollHeight: number,
  clientHeight: number,
  scrollTop: number,
): void => {
  for (const [key, value] of Object.entries({ scrollHeight, clientHeight, scrollTop })) {
    Object.defineProperty(element, key, { configurable: true, value });
  }
};

const scrollTo = async (y: number): Promise<void> => {
  Object.defineProperty(window, "scrollY", { configurable: true, value: y });
  window.dispatchEvent(new Event("scroll"));
  await delay(30);
};

const mount = async (html: string): Promise<void> => {
  document.body.innerHTML = `${html}${OUTSIDE}`;
  application = Application.start();
  registerStimeo(application);
  application.register("stimeo--presence", PresenceController);
  await tick();
};

/** Mounts one case with the inner dialog and brings its place on screen. */
const mountPlace = async (place: PlaceCase): Promise<void> => {
  await mount(place.html(INNER_DIALOG));
  await place.show?.();
  expect(gone(byId("place"))).toBe(false);
};

const widen = (): void => {
  narrow = false;
  mediaListeners.clear();
};

beforeEach(() => {
  widen();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    get matches() {
      return media.includes("min-width") && !narrow;
    },
    addEventListener: (_: string, listener: (event: { matches: boolean }) => void) =>
      mediaListeners.add(listener),
    removeEventListener: (_: string, listener: (event: { matches: boolean }) => void) =>
      mediaListeners.delete(listener),
  }));
});

afterEach(() => {
  listening.abort();
  listening = new AbortController();
  disconnectAndStopApplication(application);
  setCableConsumer(null);
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a modal inside a place that goes", () => {
  it("has a row, or a reason without one, for every component that takes content away", async () => {
    await mount("");
    const placed = Object.keys(PLACES).map((name) => name.split(",")[0]);
    const listed = [...new Set([...placed, ...Object.keys(NO_PLACE)])].sort();
    expect(listed).toEqual(controllersTakingContentAway());
    expect(Object.keys(NO_PLACE).filter((name) => placed.includes(name))).toEqual([]);
  });

  it.each(Object.entries(PLACES))(
    "closes with the place, before it goes, and leaves the page operable: %s",
    async (_, place) => {
      await mountPlace(place);
      askToOpen();
      expectModal();
      const reports = recordDialog();
      const [element, dialog] = [byId("place"), byId("modal")];

      await place.leave();

      expect(gone(element)).toBe(true);
      expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
      expect(dialog.hidden).toBe(true);
      expectPageOperable();
    },
  );

  it.each(Object.entries(PLACES).filter(([name]) => !(name in FOCUS_STAYS)))(
    "hands on the focus of a control in it: %s",
    async (name, place) => {
      await mountPlace(place);
      byId("opener").focus();
      const element = byId("place");
      const moves: string[] = [];
      const note = () => moves.push(gone(element) ? "after" : "before");
      document.addEventListener("focusin", note, { signal: listening.signal });

      await place.leave();
      await tick();

      const [component, to] = [name.split(",")[0] as string, FOCUS_TO[name] ?? "outside"];
      expect(document.activeElement?.matches(`#${to}, [${at(component, to)}]`)).toBe(true);
      expect(moves).toEqual([FOCUS_FOLLOWS.includes(name) ? "after" : "before"]);
    },
  );

  it.each(HELD.filter((name) => !STAYS_BEHIND.includes(name)))(
    "closes with a place that another target has come ahead of: %s",
    async (name) => {
      await mountPlace(PLACES[name] as PlaceCase);
      askToOpen();
      const reports = recordDialog();
      const element = byId("place");
      const next = document.createElement("div");
      const target = element.getAttributeNames().find((attribute) => attribute.endsWith("-target"));
      next.setAttribute(target as string, element.getAttribute(target as string) as string);
      element.before(next);
      await tick();

      expect(gone(element)).toBe(true);
      expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
      expect(byId("modal").hidden).toBe(true);
    },
  );

  it.each(Object.entries(TOUCHED))(
    "stays open while the place it is in stays: %s",
    async (name, touch) => {
      await mountPlace(PLACES[name] as PlaceCase);
      askToOpen();
      const reports = recordDialog();
      const written = vi.spyOn(byId("place"), "setAttribute");

      touch();
      await tick();

      expect(gone(byId("place"))).toBe(false);
      expect(reports).toEqual([]);
      expectModal();
      expect(written).not.toHaveBeenCalled();
    },
  );

  it.each(Object.entries(PLACES))(
    "closes alone for one press of Escape, and the place for the next: %s",
    async (name, place) => {
      await mountPlace(place);
      askToOpen();
      byId("ok").focus();
      const reports = recordDialog();
      const [element, heard] = [byId("place"), [] as string[]];
      onPlaceEvent(name, (type) => heard.push(type));

      pressEscape();
      pressEscape(true);
      await tick();

      expect(reports).toEqual([{ type: "close", reason: "escape", shown: true }]);
      expect(gone(element)).toBe(false);
      expect(heard).toEqual([]);

      pressEscape();
      await tick();
      expect(gone(element)).toBe(ON_ESCAPE.includes(name));
      expect(reports).toHaveLength(1);
    },
  );

  for (const kind of KINDS) {
    it.each(Object.entries(PLACES).filter(([name]) => name !== "drawer, its overlay"))(
      `leaves the press to a ${kind.kind} open inside, and takes the next one: %s`,
      async (name, place) => {
        await mount(place.html(`${INNER_DIALOG}${kind.markup("in", "")}`));
        await place.show?.();
        // A layer shown by the pointer leaves focus where it was: on its own control here.
        document.getElementById("in-trigger")?.focus();
        kind.open("in");
        expect(kind.isOpen("in")).toBe(true);
        const [element, heard] = [byId("place"), [] as string[]];
        onPlaceEvent(name, (type) => heard.push(type));

        expect(pressEscape().defaultPrevented).toBe(true);
        pressEscape(true);
        await tick();

        expect(kind.isOpen("in")).toBe(false);
        expect(gone(element)).toBe(false);
        expect(heard).toEqual([]);

        if (!element.contains(document.activeElement)) byId("opener").focus();
        pressEscape();
        await tick();
        expect(gone(element)).toBe(ON_ESCAPE.includes(name));
      },
    );
  }

  for (const kind of LAYERS.filter(({ kind }) => kind === "tooltip" || kind === "hover-card")) {
    it.each(["combobox", "multi-select"])(
      `leaves the press to a ${kind.kind} the pointer shows while focus is in the field: %s`,
      async (name) => {
        const place = PLACES[name] as PlaceCase;
        await mount(place.html(kind.markup("in", "")));
        byId("query").focus();
        await place.show?.();
        kind.open("in");
        expect(kind.isOpen("in")).toBe(true);

        expect(pressEscape().defaultPrevented).toBe(true);
        expect(kind.isOpen("in")).toBe(false);
        expect(gone(byId("place"))).toBe(false);

        expect(pressEscape().defaultPrevented).toBe(true);
        expect(gone(byId("place"))).toBe(true);
        expect(pressEscape().defaultPrevented).toBe(false);
      },
    );
  }

  describe.each(["toast", "dismissible, on Escape"])("Escape in %s", (name) => {
    /** Opens `kind` inside the place, with focus on its control. */
    const openInside = async (kind: (typeof LAYERS)[number]): Promise<HTMLElement> => {
      const place = PLACES[name] as PlaceCase;
      await mount(
        place.html(`<button type="button" id="own">Own</button>${kind.markup("in", "")}`),
      );
      byId("in-trigger").focus();
      kind.open("in");
      expect(kind.isOpen("in")).toBe(true);
      return byId("place");
    };

    it.each(LAYERS)("closes nothing for a press that is not its own: $kind", async (kind) => {
      const place = await openInside(kind);
      const target = document.activeElement as HTMLElement;

      expect(typeKey(target, "Escape", { repeat: true }).defaultPrevented).toBe(true);
      typeKey(target, "Escape", { isComposing: true });
      const taken = keyEvent("Escape");
      taken.preventDefault();
      typeKey(target, taken);

      expect(kind.isOpen("in")).toBe(true);
      expect(gone(place)).toBe(false);
    });

    it.each(LAYERS)("stays for a press made outside it: $kind", async (kind) => {
      const place = await openInside(kind);
      const outside = byId("outside");
      // A modal keeps the page around it inert, so no press starts there.
      if (outside.closest("[inert]")) return expect(kind.kind).toBe("dialog");

      press(outside, "Escape");
      expect(gone(place)).toBe(false);
    });

    it("goes for a press made on its own control while a menu focus has left is open", async () => {
      const kind = LAYERS.find((layer) => layer.kind === "dropdown") as (typeof LAYERS)[number];
      const place = await openInside(kind);

      press(byId("own"), "Escape");
      expect(gone(place)).toBe(true);
    });
  });

  it.each(HELD.filter((name) => !GOES_LATER.includes(name)))(
    "closes with a place whose target attribute is away as it goes: %s",
    async (name) => {
      const place = PLACES[name] as PlaceCase;
      await mountPlace(place);
      askToOpen();
      const reports = recordDialog();
      const element = byId("place");
      const target = element.getAttributeNames().find((attribute) => attribute.endsWith("-target"));

      let left: unknown;
      withoutAttribute(element, target as string, () => {
        left = place.leave();
        // Nothing but the leave itself has run yet: no callback, and no timer.
        expect(reports).toHaveLength(1);
      });
      await left;

      expect(gone(element)).toBe(true);
      expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
      expectPageOperable();
    },
  );

  it.each(Object.entries(PLACES))(
    "closes with the place when focus is on nothing: %s",
    async (_, place) => {
      await mountPlace(place);
      askToOpen();
      const reports = recordDialog();
      (document.activeElement as HTMLElement).blur();

      await place.leave();

      expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
      expectPageOperable();
    },
  );

  it.each(Object.entries(PLACES))(
    "stays closed, and says nothing, when asked for in a place that has gone: %s",
    async (_, place) => {
      await mountPlace(place);
      const [opener, dialog] = [byId("opener"), byId("modal")];
      const reports = recordDialog();
      await place.leave();

      askToOpen(opener);

      expect(reports).toEqual([]);
      expect(dialog.hidden).toBe(true);
      expectPageOperable();
    },
  );

  it.each(Object.entries(PLACES))(
    "stays closed when a listener of the place's own events asks for it: %s",
    async (name, place) => {
      await mountPlace(place);
      const [element, opener, dialog] = [byId("place"), byId("opener"), byId("modal")];
      const reports = recordDialog();
      const heard: string[] = [];
      onPlaceEvent(name, (type) => {
        heard.push(type);
        askToOpen(opener);
      });

      await place.leave();

      expect(heard).toHaveLength(placeEvents(name).length);
      expect(gone(element)).toBe(true);
      expect(dialog.hidden).toBe(true);
      expectPageOperable();
      expect(reports).toEqual([]);
    },
  );

  // `reset-on-restore` reports each run of its action, not a move of a state.
  it.each(Object.entries(PLACES).filter(([name]) => !name.startsWith("reset-on-restore")))(
    "goes once when a listener of the modal takes it away first: %s",
    async (name, place) => {
      await mountPlace(place);
      askToOpen();
      const [element, dialog] = [byId("place"), byId("modal")];
      const reports = recordDialog();
      const heard: string[] = [];
      onPlaceEvent(name, (type) => heard.push(type));
      let nested: unknown;
      byId("opener").parentElement?.addEventListener("stimeo--dialog:close", () => {
        nested = place.leave();
      });

      await place.leave();
      await nested;

      expect(gone(element)).toBe(true);
      expect(reports.map(({ type }) => type)).toEqual(["close"]);
      expect(heard).toEqual(placeEvents(name));
      expect(dialog.hidden).toBe(true);
      expectPageOperable();
    },
  );
});

/** Says which element holds focus, across two mounts of the same markup. */
const focusedPath = (): string => {
  const path: string[] = [];
  for (let node = document.activeElement; node; node = node.parentElement) {
    const index = node.parentElement ? [...node.parentElement.children].indexOf(node) : 0;
    path.unshift(`${node.localName}${node.id && `#${node.id}`}:${index}`);
  }
  return path.join(" > ");
};

describe("focus in a modal that a place closes", () => {
  /** Where focus goes from the button inside once the place leaves with no modal open. */
  const usualFocus = async (place: PlaceCase): Promise<string> => {
    await mountPlace(place);
    byId("opener").focus();
    await place.leave();
    const usual = focusedPath();
    disconnectAndStopApplication(application);
    widen();
    return usual;
  };

  it.each(Object.entries(PLACES))(
    "goes back to its opener, for the place to send on its usual way: %s",
    async (_, place) => {
      const usual = await usualFocus(place);
      await mountPlace(place);
      askToOpen();
      byId("ok").focus();

      await place.leave();

      expect(focusedPath()).toBe(usual);
    },
  );

  it.each(Object.entries(PLACES))(
    "goes the same way when a listener of the modal's own close takes the place away: %s",
    async (_, place) => {
      const usual = await usualFocus(place);
      await mountPlace(place);
      askToOpen();
      byId("ok").focus();
      let left: unknown;
      byId("opener").parentElement?.addEventListener("stimeo--dialog:close", () => {
        left = place.leave();
      });

      byId("ok").click();
      await left;

      expect(focusedPath()).toBe(usual);
      expectPageOperable();
    },
  );
});

/** The rows a component removes, with the control focus goes to when none is left. */
const REMOVED: Record<string, string> = {
  "direct-upload": "outside",
  "direct-upload, its list replaced": "outside",
  "file-dropzone": "choose",
  "multi-select, a chip": "query",
  "multi-select, the chip of an option toggled off": "query",
  "multi-select, the chip of an option a page morph deselects": "query",
  "portal, its content replaced": "outside",
  presence: "outside",
  "presence, a peer that is this client now": "outside",
  "presence, moved to another channel": "outside",
  "tags-input": "query",
};

describe("focus inside a row that is removed", () => {
  it.each(
    Object.entries(REMOVED).flatMap(([name, id]) => [
      { name, id, from: "a modal open inside", open: true },
      { name, id, from: "its own button", open: false },
    ]),
  )("goes from $from to a control that stays: $name", async ({ name, id, open }) => {
    const place = PLACES[name] as PlaceCase;
    await mountPlace(place);
    byId("opener").focus();
    if (open) askToOpen();

    await place.leave();

    expect(document.getElementById("place")).toBeNull();
    expect(document.activeElement).toBe(byId(id));
  });
});

describe("a modal inside a place another element takes over", () => {
  // One place shows the state at a time: the first of its targets.
  it.each([
    "alert-dialog",
    "command-palette",
    "command-palette, its empty region",
    "confirm",
    "context-menu",
    "dialog",
    "drawer",
    "dropdown",
    "empty-state",
    "hover-card",
    "menu",
    "popover",
    "sidebar",
    "skeleton",
  ])("closes before the earlier element is hidden: %s", async (name) => {
    await mountPlace(PLACES[name] as PlaceCase);
    askToOpen();
    expectModal();
    const reports = recordDialog();
    const earlier = byId("place");
    const successor = document.createElement("div");
    for (const { name: attribute, value } of earlier.attributes) {
      if (/-target$|^id$|^role$|^aria-/.test(attribute)) successor.setAttribute(attribute, value);
    }

    earlier.before(successor);
    await tick();

    expect(gone(earlier)).toBe(true);
    expect(gone(successor)).toBe(false);
    expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
    expect(byId("modal").hidden).toBe(true);
  });
});

/** The places a component gives a `hidden` of the page's own back to, which takes them away. */
const GIVEN_BACK = [
  "accordion, opened",
  "alert-dialog",
  "alert-dialog, confirmed",
  "breadcrumb",
  "breadcrumb, by its button",
  "bulk-select",
  "carousel",
  "collapsible",
  "collapsible, during its transition",
  "combobox",
  "command-palette",
  "command-palette, its empty region",
  "confirm",
  "context-menu",
  "dialog",
  "drawer",
  "drawer, its overlay",
  "dropdown",
  "empty-state",
  "empty-state, its list",
  "filter, a group",
  "filter, its empty element",
  "hover-card",
  "idle",
  "menu",
  "menubar",
  "menubar, its top taken off the page",
  "multi-select",
  "navigation-menu",
  "network-status",
  "network-status, back online",
  "popover",
  "scroll-visibility",
  "optimistic, rolled back",
  "sidebar",
  "sidebar, turning into an overlay",
  "skeleton",
  "stick-to-bottom",
  "tabs",
  "tree-view",
  "tree-view, collapsed by a page morph",
];

/** Those of {@link GIVEN_BACK} that are modals: one still open without its surface moves no focus. */
const MODALS = [
  "alert-dialog",
  "alert-dialog, confirmed",
  "command-palette",
  "confirm",
  "dialog",
  "drawer",
  "drawer, its overlay",
  "sidebar",
];

describe("a modal inside a place its component lets go of", () => {
  const targetOf = (element: Element): string | undefined =>
    element.getAttributeNames().find((attribute) => attribute.endsWith("-target"));

  type Way = "its target attribute" | "the identifier";
  const letGo = async (way: Way, place: Element): Promise<void> => {
    const root = document.getElementById("root") ?? place;
    if (way === "the identifier") root.setAttribute("data-controller", "");
    else place.removeAttribute(targetOf(place) as string);
    await tick();
    await tick();
  };

  /** The page writes `hidden` on what starts closed. */
  const startingHidden = (place: PlaceCase): PlaceCase => ({
    ...place,
    html: (inside) => {
      const page = document.createElement("template");
      page.innerHTML = place.html(inside);
      page.content.querySelector("#place")?.setAttribute("hidden", "");
      return page.innerHTML;
    },
  });

  const WAYS: Way[] = ["its target attribute", "the identifier"];
  const CASES = Object.keys(PLACES).flatMap((name) => WAYS.map((way) => [name, way] as const));

  it.each(CASES)("closes only if that takes the place away: %s, without %s", async (name, way) => {
    const row = PLACES[name] as PlaceCase;
    const goes = GIVEN_BACK.includes(name);
    await mountPlace(goes ? startingHidden(row) : row);
    const place = byId("place");
    // A place without an attribute of its own has only the identifier to lose.
    if (way === "its target attribute" && !targetOf(place)) return;
    const modal = byId("modal");
    askToOpen();
    byId("ok").focus();
    const reports = recordDialog();

    await letGo(way, place);

    expect(place.hidden).toBe(goes);
    if (place.isConnected) {
      expect(reports).toEqual(goes ? [{ type: "close", reason: "container", shown: true }] : []);
      expect(modal.hidden).toBe(goes);
    }
    if (place.isConnected && !goes) return expectModal();
    // A modal whose surface is away for now holds the page until it is closed.
    typeKey(document.body, "Escape");
    await tick();
    expectPageOperable();
  });

  const movesFocus = ([name, way]: readonly [string, Way]): boolean =>
    GIVEN_BACK.includes(name) && !(way === "its target attribute" && MODALS.includes(name));

  it.each(CASES.filter(movesFocus))(
    "hands focus to a control that stays: %s, without %s",
    async (name, way) => {
      await mountPlace(startingHidden(PLACES[name] as PlaceCase));
      const place = byId("place");
      askToOpen();
      byId("ok").focus();

      await letGo(way, place);

      expect(place.contains(document.activeElement)).toBe(false);
      expect(document.activeElement).not.toBe(document.body);
    },
  );

  it.each(GIVEN_BACK)("reports nothing for a place taken off the page: %s", async (name) => {
    await mountPlace(startingHidden(PLACES[name] as PlaceCase));
    askToOpen();
    const reports = recordDialog();

    byId("place").remove();
    await tick();
    await tick();

    expect(reports).toEqual([]);
    typeKey(document.body, "Escape");
    await tick();
    expectPageOperable();
  });

  it.each([
    ["moves within the page", (root: Element) => document.body.append(root)],
    ["leaves the page", (root: Element) => root.remove()],
  ])("reports nothing as the whole component %s", async (_, go) => {
    for (const name of GIVEN_BACK) {
      await mountPlace(startingHidden(PLACES[name] as PlaceCase));
      askToOpen();
      const reports = recordDialog();

      go(byId("root"));
      await tick();
      await tick();

      expect({ name, reports }).toEqual({ name, reports: [] });
      disconnectAndStopApplication(application);
      widen();
    }
  });
});

describe("a modal inside a target another one comes ahead of", () => {
  /** The targets around the place, itself included, by the attribute that makes each one. */
  const targetsAround = (): [Element, string][] => {
    const found: [Element, string][] = [];
    for (let node: Element | null = byId("place"); node; node = node.parentElement) {
      for (const name of node.getAttributeNames())
        if (/-target$/.test(name)) found.push([node, name]);
    }
    return found;
  };

  it.each(Object.entries(PLACES))(
    "stays open with its place, or closes with a report: %s",
    async (_, place) => {
      await mountPlace(place);
      const count = targetsAround().length;
      for (let index = 0; index < count; index += 1) {
        disconnectAndStopApplication(application);
        widen();
        await mountPlace(place);
        askToOpen();
        const reports = recordDialog();
        const element = byId("place");
        const [target, attribute] = targetsAround()[index] as [Element, string];
        const ahead = document.createElement(target.localName);
        ahead.setAttribute(attribute, target.getAttribute(attribute) ?? "");

        target.before(ahead);
        await tick();

        if (reports.length === 0) {
          expect(gone(element)).toBe(false);
          expectModal();
        } else {
          expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
          expect(document.getElementById("modal")?.hidden ?? true).toBe(true);
        }
      }
    },
  );

  it("closes in a preview a file dropzone moves to that list, and focus stays on its button", async () => {
    await mountPlace(PLACES["file-dropzone"] as PlaceCase);
    askToOpen();
    const reports = recordDialog();
    const list = document.createElement("div");
    list.setAttribute("data-stimeo--file-dropzone-target", "list");

    byId("place").parentElement?.before(list);
    await tick();

    expect(list.contains(byId("place"))).toBe(true);
    expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
    expect(document.activeElement).toBe(byId("opener"));
    expectPageOperable();
    askToOpen();
    expectModal();
  });
});

describeContainerTakeover("file-dropzone", {
  html: (inside) => `
    <div id="root" data-controller="stimeo--file-dropzone">
      <div ${at("file-dropzone", "zone")}>
        <button type="button" id="choose" ${at("file-dropzone", "trigger")}>Choose</button>
        <input type="file" aria-label="Files" ${at("file-dropzone", "input")}>
      </div>
      <div ${at("file-dropzone", "list")}><div id="place">${inside}</div></div>
    </div>`,
  target: at("file-dropzone", "list"),
  focus: "choose",
});

describeContainerTakeover("multi-select", {
  html: (inside) => chipField("multi-select", chipOptions("multi-select", ["apple"]), inside),
  target: at("multi-select", "tags"),
  focus: "query",
});

describeContainerTakeover("tags-input", {
  html: (inside) => `
    <div id="root" data-controller="stimeo--tags-input">
      <div ${at("tags-input", "tags")}>
        <span id="place" data-value="a" ${at("tags-input", "tag")}>${inside}</span></div>
      <input id="query" aria-label="Tag" ${at("tags-input", "input")}>
    </div>`,
  target: at("tags-input", "tags"),
  focus: "query",
});

describeContainerTakeover("toast", {
  html: (inside) => `
    <div id="root" data-controller="stimeo--toast">
      <ol ${at("toast", "list")}><li id="place" ${at("toast", "item")}>${inside}</li></ol>
    </div>`,
  target: at("toast", "list"),
  focus: "root",
});

describe("a modal inside a place that stays", () => {
  const expectUntouched = (reports: unknown[]) => {
    expect(gone(byId("place"))).toBe(false);
    expect(reports).toEqual([]);
    expectModal();
  };

  it.each<[string, () => unknown]>([
    ["command-palette, its empty region", () => type("query", "zzzz")],
    [
      "skeleton",
      async () => {
        const later = document.createElement("div");
        later.setAttribute("data-stimeo--skeleton-target", "content");
        byId("root").append(later);
        await tick();
      },
    ],
  ])("stays open while the state is only shown again: %s", async (name, again) => {
    await mountPlace(PLACES[name] as PlaceCase);
    askToOpen();
    const reports = recordDialog();
    await again();
    expectUntouched(reports);
  });

  it("stays open in a collapsible that is asked to close once it is turned off", async () => {
    await mountPlace(PLACES.collapsible as PlaceCase);
    const collapsible = control<Controller & { toggle(): void }>("root", "collapsible");
    askToOpen();
    const reports = recordDialog();
    application.unload("stimeo--collapsible");
    collapsible.toggle();
    expectUntouched(reports);
  });

  it("stays open in a panel the page shows itself when its drawer, closed already, is asked to close", async () => {
    await mount(PLACES.drawer?.html(INNER_DIALOG) ?? "");
    byId("place").hidden = false;
    byId("place").parentElement?.removeAttribute("hidden");
    askToOpen();
    const reports = recordDialog();
    call("drawer", "close");
    expectUntouched(reports);
  });

  it("stays open in the chip row of a multi-select unloaded as another row comes ahead of it", async () => {
    const page = chipField("multi-select", chipOptions("multi-select", ["apple"]), "");
    const row = `<ul id="place" ${at("multi-select", "tags")}>${INNER_DIALOG}</ul>`;
    await mount(page.replace(/<div id="chips"[^>]*><\/div>/, row));
    askToOpen();
    const reports = recordDialog();
    // It hears of the row right after Stimulus, ahead of what the callbacks have scheduled.
    const observer = new MutationObserver(() => application.unload("stimeo--multi-select"));
    observer.observe(byId("root"), { childList: true });
    putAheadOf(byId("place"));
    await tick();
    observer.disconnect();
    expectUntouched(reports);
  });

  it("stays open in a row that is one of the fewest a nested form keeps", async () => {
    await mountPlace(PLACES["nested-form"] as PlaceCase);
    byId("root").setAttribute("data-stimeo--nested-form-min-value", "1");
    await tick();
    askToOpen();
    const reports = recordDialog();
    byId("remove").click();
    expectUntouched(reports);
  });
});

/** Puts another element of the same target ahead of `element`. */
const putAheadOf = (element: Element): void => {
  const target = element.getAttributeNames().find((name) => name.endsWith("-target")) as string;
  const ahead = document.createElement(element.localName);
  ahead.setAttribute(target, element.getAttribute(target) as string);
  element.before(ahead);
};
const nothing = (): void => {};
const pressToken = () => byId("token").setAttribute("aria-pressed", "true");
/** Makes the page one Turbo restored from its cache, in the eyes of `identifier`. */
const markRestored = (identifier = "reset-on-restore") =>
  byId("root").setAttribute(`data-stimeo--${identifier}-lived`, "");
const takeOver = () => putAheadOf(byId("place"));

/** The markup of a connection that takes the place away, and what it still needs for that. */
type Case = [name: string, html: (inside: string) => string, prepare: () => unknown];
const placed = (name: string, prepare: () => unknown = nothing): Case => [
  name,
  (PLACES[name] as PlaceCase).html,
  prepare,
];
const CONNECTING: Case[] = [
  placed("alert-dialog"),
  placed("breadcrumb", () => {
    Object.defineProperty(byId("trail"), "scrollWidth", { configurable: true, value: 900 });
    Object.defineProperty(byId("trail"), "clientWidth", { configurable: true, value: 300 });
  }),
  placed("bulk-select", () => byId("row").removeAttribute("checked")),
  placed("carousel", takeOver),
  placed("collapsible", () => {
    byId("root").querySelector("[aria-expanded]")?.setAttribute("aria-expanded", "false");
  }),
  placed("combobox"),
  placed("command-palette", () => markRestored("command-palette")),
  placed("command-palette, its empty region"),
  placed("confirm"),
  [
    "conditional-fields",
    (inside) => `
      <div id="root" data-controller="stimeo--conditional-fields">
        <input type="checkbox" aria-label="More" ${at("conditional-fields", "trigger")}>
        <div id="place" data-when-checked ${at("conditional-fields", "region")}>${inside}</div>
      </div>`,
    nothing,
  ],
  placed("context-menu"),
  placed("dialog"),
  placed("drawer"),
  placed("drawer, its overlay"),
  placed("dropdown"),
  placed("empty-state", () => byId("list").append(document.createElement("li"))),
  placed("empty-state, its list", () => byId("only").remove()),
  [
    "file-dropzone",
    (inside) => `
      <div id="root" data-controller="stimeo--file-dropzone">
        <div ${at("file-dropzone", "zone")}>
          <input type="file" aria-label="Files" ${at("file-dropzone", "input")}>
        </div>
        <ul id="place" ${at("file-dropzone", "list")}><li>${inside}</li></ul>
      </div>`,
    takeOver,
  ],
  placed("filter", pressToken),
  placed("filter, a group", pressToken),
  placed("filter, its empty element", () => byId("token").setAttribute("aria-pressed", "false")),
  placed("hover-card"),
  placed("idle"),
  [
    "idle, its prompt",
    (inside) => `
      <div id="root" data-controller="stimeo--idle">
        <div id="place" ${at("idle", "prompt")}>${inside}</div>
      </div>`,
    nothing,
  ],
  placed("menu"),
  placed("menubar"),
  placed("multi-select"),
  [
    "multi-select, a chip the page served",
    (inside) =>
      chipField("multi-select", chipOptions("multi-select", ["apple"], ["pear"]), "").replace(
        /<div id="chips"[^>]*>/,
        `$&<div id="place" data-value="apple" ${at("multi-select", "tag")}>${inside}</div>`,
      ),
    nothing,
  ],
  placed("navigation-menu"),
  placed("network-status"),
  placed("optimistic, rolled back", () => {
    byId("root").setAttribute("data-optimistic", "true");
    byId("place").setAttribute("data-stimeo--optimistic-hidden-lease", '["",null]');
  }),
  placed("popover"),
  placed("reset-on-restore", () => markRestored()),
  placed("reset-on-restore, removed", () => markRestored()),
  placed("scroll-visibility"),
  placed("sidebar", () => setNarrow(true)),
  placed("skeleton", () => byId("root").setAttribute("data-state", "loading")),
  placed("stick-to-bottom"),
  placed("tabs", takeOver),
  [
    "tags-input",
    (inside) => `
      <div id="root" data-controller="stimeo--tags-input">
        <div id="place" ${at("tags-input", "tags")}>${inside}</div>
        <input aria-label="Tag" ${at("tags-input", "input")}>
      </div>`,
    takeOver,
  ],
  placed("tree-view", () => byId("branch").setAttribute("aria-expanded", "false")),
];

/** Mounts `html` with the controller of `#root` withheld, and the place on screen. */
const mountWithheld = async (html: string): Promise<void> => {
  await mount(withheld(html));
  for (let node: Element | null = byId("place"); node; node = node.parentElement) {
    node.removeAttribute("hidden");
  }
};

/** Connects the controller {@link mountWithheld} left out, as a morph that adds it does. */
const connectRoot = async (): Promise<void> => {
  byId("root").setAttribute("data-controller", byId("root").getAttribute("data-later") as string);
  await tick();
};

/** The surface of the outer modal in the cases below, and what the page has to go to from it. */
const outerModal =
  (identifier: string, target: string, attributes = "") =>
  (inside: string) =>
    `
  <div id="root" data-controller="stimeo--${identifier}" ${attributes}>
    ${
      /^(command-palette|confirm)$/.test(identifier)
        ? ""
        : `<button type="button" id="trigger" ${at(identifier, "trigger")}>Trigger</button>`
    }
    <div id="place" role="dialog" aria-modal="true" aria-label="Outer"
         ${at(identifier, target)} hidden>
      <input id="field" aria-label="Field" ${
        identifier === "command-palette" ? at(identifier, "input") : ""
      }>${inside}
    </div>
  </div>`;

/** The modals that hide a surface of their own, by where focus goes from it. */
const OUTER_MODALS: [
  name: string,
  html: (inside: string) => string,
  prepare: () => unknown,
  to: string,
][] = [
  ["alert-dialog", outerModal("alert-dialog", "dialog"), nothing, "trigger"],
  [
    "command-palette",
    outerModal("command-palette", "dialog"),
    () => markRestored("command-palette"),
    "outside",
  ],
  ["confirm", outerModal("confirm", "dialog"), nothing, "outside"],
  ["dialog", outerModal("dialog", "dialog"), nothing, "trigger"],
  ["drawer", outerModal("drawer", "panel"), nothing, "trigger"],
  ["drawer, its overlay", outerModal("drawer", "overlay"), nothing, "trigger"],
];

/** With the one that turns into a modal in a narrow viewport. */
const SURFACES: typeof OUTER_MODALS = [
  ...OUTER_MODALS,
  ["sidebar", outerModal("sidebar", "panel"), () => setNarrow(true), "trigger"],
];

describe("a modal open inside a place that goes as its component connects", () => {
  /** The components that open their surface as they connect over a place that goes. */
  const OPENS = "command-palette, its empty region";

  it.each(CONNECTING.filter(([name]) => name !== OPENS))(
    "closes before the content goes, and the page works again: %s",
    async (_, html, prepare) => {
      await mountWithheld(html(INNER_DIALOG));
      await prepare();
      askToOpen();
      expectModal();
      const place = byId("place");
      const modal = byId("modal");
      const reports = recordDialog();

      await connectRoot();

      expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
      expect(modal.hidden || !modal.isConnected).toBe(true);
      expect(gone(place)).toBe(true);
      expectPageOperable();
    },
  );

  it.each<[string, (inside: string) => string, string]>([
    [
      "command-palette, by its markup",
      (PLACES["command-palette"] as PlaceCase).html,
      "command-palette",
    ],
    [
      "command-palette, by its Value",
      outerModal("command-palette", "dialog", 'data-stimeo--command-palette-open-value="true"'),
      "command-palette",
    ],
    [OPENS, (PLACES[OPENS] as PlaceCase).html, "command-palette"],
    [
      "drawer, by its Value",
      outerModal("drawer", "panel", 'data-stimeo--drawer-open-value="true"'),
      "drawer",
    ],
  ])("closes before the surface around it opens: %s", async (_, html, identifier) => {
    await mountWithheld(html(INNER_DIALOG));
    askToOpen();
    expectModal();
    const reports = recordDialog();

    await connectRoot();

    expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
    expect(byId("modal").hidden).toBe(true);
    expect(byId("outside").closest("[inert]")).not.toBeNull();
    expect(document.body.style.overflow).toBe("hidden");

    call(identifier, "close");
    expectPageOperable();
  });

  it("closes the most recently opened first, across the panel and the overlay of a drawer", async () => {
    const inner = (id: string) => `
      <div id="${id}" data-controller="stimeo--dialog">
        <div role="dialog" aria-label="${id}" ${at("dialog", "dialog")} hidden>
          <button type="button">OK</button>
        </div>
      </div>`;
    await mountWithheld(`
      <div id="root" data-controller="stimeo--drawer">
        <div id="place" ${at("drawer", "overlay")}>${inner("first")}</div>
        <div role="dialog" aria-label="Outer" ${at("drawer", "panel")}>${inner("second")}
          ${inner("third")}</div>
      </div>`);
    const order: string[] = [];
    for (const id of ["second", "first", "third"]) {
      byId(id).addEventListener("stimeo--dialog:close", () => order.push(id));
      control<DialogController>(id, "dialog").open();
    }

    await connectRoot();

    expect(order).toEqual(["third", "first", "second"]);
    expectPageOperable();
  });

  /** Asks the outer modal to open, `confirm` from an event of a control as its action gets it. */
  const openOuter = (name: string): void => {
    const identifier = name.split(",")[0] as string;
    if (identifier !== "confirm") {
      call(identifier, "open");
      return;
    }
    const event = new Event("click");
    byId("outside").dispatchEvent(event);
    control<ConfirmController>("root", "confirm").request(event);
  };

  it.each(SURFACES)("hands focus to a control that stays: %s", async (_, html, prepare, to) => {
    await mountWithheld(html(INNER_DIALOG));
    await prepare();
    askToOpen();
    byId("ok").focus();

    await connectRoot();

    expect(document.activeElement).toBe(byId(to));
  });

  it.each(SURFACES)(
    "moves focus out of a surface no modal is open in, too: %s",
    async (_, html, prepare, to) => {
      await mountWithheld(html(INNER_DIALOG));
      await prepare();
      byId("field").focus();

      await connectRoot();

      expect(document.activeElement).toBe(byId(to));
    },
  );

  it.each(SURFACES)("leaves focus elsewhere alone: %s", async (_, html, prepare) => {
    await mountWithheld(`<button type="button" id="before">Before</button>${html(INNER_DIALOG)}`);
    await prepare();
    byId("before").focus();

    await connectRoot();

    expect(document.activeElement).toBe(byId("before"));
  });

  it.each(SURFACES)(
    "stays closed when a listener of the modal's close asks for the surface: %s",
    async (name, html, prepare) => {
      await mountWithheld(html(INNER_DIALOG));
      await prepare();
      askToOpen();
      byId("opener").parentElement?.addEventListener("stimeo--dialog:close", () => {
        openOuter(name);
      });

      await connectRoot();

      expect(byId("place").hidden).toBe(true);
      expectPageOperable();
    },
  );

  it.each(SURFACES)(
    "stays closed when a listener of the focus it moves asks for the surface: %s",
    async (name, html, prepare, to) => {
      await mountWithheld(html(INNER_DIALOG));
      await prepare();
      askToOpen();
      let asked = 0;
      byId(to).addEventListener("focus", () => {
        asked += 1;
        openOuter(name);
      });

      await connectRoot();

      expect(asked).toBe(1);
      expect(byId("place").hidden).toBe(true);
      expectPageOperable();
    },
  );

  describe("a drawer whose overlay stands beside its panel", () => {
    const drawer = `
      <div id="root" data-controller="stimeo--drawer">
        <button type="button" id="trigger" ${at("drawer", "trigger")}>Trigger</button>
        <div id="place" role="dialog" aria-label="Outer" ${at("drawer", "panel")}>
          <input id="field" aria-label="Field">
        </div>
        <div ${at("drawer", "overlay")}><button type="button" id="dismiss">Close</button></div>
      </div>`;

    it("moves focus from the panel past the overlay, which goes as well", async () => {
      await mountWithheld(drawer);
      (byId("trigger") as HTMLButtonElement).disabled = true;
      byId("field").focus();
      const focused: string[] = [];
      document.addEventListener("focusin", (event) => focused.push((event.target as Element).id), {
        signal: listening.signal,
      });

      await connectRoot();

      expect(focused).toEqual(["outside"]);
    });

    it("stays closed when a listener of the focus from the overlay asks for it", async () => {
      await mountWithheld(drawer);
      byId("dismiss").focus();
      let asked = 0;
      byId("trigger").addEventListener("focus", () => {
        asked += 1;
        call("drawer", "open");
      });

      await connectRoot();

      expect(asked).toBe(1);
      expect(document.activeElement).toBe(byId("trigger"));
      expect(byId("place").hidden).toBe(true);
      expectPageOperable();
    });
  });
});

describe("a modal open inside a surface that moves within the page", () => {
  it.each([
    ["command-palette", PLACES["command-palette"] as PlaceCase],
    ["drawer", PLACES.drawer as PlaceCase],
  ])("stays open with the surface: %s", async (name, place) => {
    await mountPlace(place);
    askToOpen();
    expectModal();
    const reports = recordDialog();

    document.body.prepend(byId("root"));
    await tick();

    expect(gone(byId("place"))).toBe(false);
    expect(byId("modal").hidden).toBe(false);
    expect(reports).toEqual([]);
    expectModal();
    call(name, "close");
    expect(byId("modal").hidden).toBe(true);
    expectPageOperable();
  });
});

/** The modals a page can write open, by the attribute that says so. */
const WRITTEN_OPEN: Record<string, { html: string; value: string }> = {
  "command-palette": {
    html: `
      <div id="inner" data-controller="stimeo--command-palette"
           data-stimeo--command-palette-open-value="true">
        <div id="modal" role="dialog" aria-modal="true" aria-label="Inner"
             ${at("command-palette", "dialog")}>
          <input aria-label="Command" ${at("command-palette", "input")}>
        </div>
      </div>`,
    value: "data-stimeo--command-palette-open-value",
  },
  drawer: {
    html: `
      <div id="inner" data-controller="stimeo--drawer" data-stimeo--drawer-open-value="true">
        <div id="modal" role="dialog" aria-modal="true" aria-label="Inner" data-state="open"
             ${at("drawer", "panel")}><button type="button">OK</button></div>
      </div>`,
    value: "data-stimeo--drawer-open-value",
  },
};

describe("a modal the page wrote open inside a surface that starts closed", () => {
  type Order = "the inner one first" | "the outer one first" | "in one go";
  type Case = [inner: string, outer: string, order: Order, ...rest: (typeof OUTER_MODALS)[number]];
  /** One identifier connects its elements in document order. Two connect in the order registered. */
  const orders = (inner: string, outer: string): Order[] =>
    outer.startsWith(inner) ? ["in one go"] : ["the inner one first", "the outer one first"];
  const CASES = OUTER_MODALS.flatMap((outer) =>
    Object.keys(WRITTEN_OPEN).flatMap((inner) =>
      orders(inner, outer[0]).map((order): Case => [inner, outer[0], order, ...outer]),
    ),
  );
  const later = (html: string): string => html.replaceAll("data-controller=", "data-later=");

  const connectBoth = async (order: Order): Promise<void> => {
    for (const id of order === "the inner one first" ? ["inner", "root"] : ["root", "inner"]) {
      byId(id).setAttribute("data-controller", byId(id).getAttribute("data-later") as string);
      if (order !== "in one go") await tick();
    }
    await tick();
  };

  it.each(CASES)(
    "ends closed with the page working: %s in %s, %s",
    async (inner, _, order, __, html, prepare) => {
      const { html: inside, value } = WRITTEN_OPEN[inner] as { html: string; value: string };
      await mount(later(html(inside)));
      byId("place").hidden = false;
      await prepare();

      await connectBoth(order);

      expect(byId("place").hidden).toBe(true);
      expect(byId("modal").hidden).toBe(true);
      expect(byId("inner").getAttribute(value)).toBe("false");
      expectPageOperable();
    },
  );

  it.each(CASES)(
    "starts closed without a report on a page restored from the cache: %s in %s, %s",
    async (inner, outer, order, __, html) => {
      const { html: inside } = WRITTEN_OPEN[inner] as { html: string; value: string };
      await mount(later(html(inside)));
      byId("place").hidden = false;
      markRestored(outer.split(",")[0]);
      byId("inner").setAttribute(`data-stimeo--${inner}-lived`, "");
      const heard: string[] = [];
      for (const type of ["open", "close", "cancel", "resolve"]) {
        for (const name of ["alert-dialog", "command-palette", "confirm", "dialog", "drawer"]) {
          document.addEventListener(`stimeo--${name}:${type}`, () => heard.push(type), {
            signal: listening.signal,
          });
        }
      }

      await connectBoth(order);

      expect(byId("place").hidden).toBe(true);
      expect(byId("modal").hidden).toBe(true);
      expect(heard).toEqual([]);
      expectPageOperable();
    },
  );
});

describe("a modal open inside an element that becomes a target later", () => {
  /** The attribute that makes the place what the component hides. */
  const takeTarget = (): [string, string] => {
    const place = byId("place");
    const name = place.getAttributeNames().find((attribute) => attribute.endsWith("-target"));
    if (!name) throw new Error("The place is no target");
    const value = place.getAttribute(name) as string;
    place.removeAttribute(name);
    return [name, value];
  };

  /** Mounts `html` with the place no target yet, and on screen. */
  const mountWithoutTarget = async (html: string): Promise<() => Promise<void>> => {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    document.body.replaceChildren(holder);
    const [name, value] = takeTarget();
    await mount(holder.innerHTML);
    for (let node: Element | null = byId("place"); node; node = node.parentElement) {
      node.removeAttribute("hidden");
    }
    await tick();
    return async () => {
      byId("place").setAttribute(name, value);
      await tick();
    };
  };

  it.each([
    "alert-dialog",
    "carousel",
    "combobox",
    "command-palette",
    "command-palette, its empty region",
    "confirm",
    "context-menu",
    "dialog",
    "drawer",
    "drawer, its overlay",
    "dropdown",
    "hover-card",
    "menu",
    "menubar",
    "multi-select",
    "network-status",
    "popover",
    "sidebar",
    "stick-to-bottom",
  ])("closes before the element is hidden: %s", async (name) => {
    if (name === "sidebar") setNarrow(true);
    const arrive = await mountWithoutTarget((PLACES[name] as PlaceCase).html(INNER_DIALOG));
    askToOpen();
    expectModal();
    const reports = recordDialog();

    await arrive();

    expect(gone(byId("place"))).toBe(true);
    expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
    expect(byId("modal").hidden).toBe(true);
    expectPageOperable();
  });

  it.each(SURFACES)("hands focus to a control that stays: %s", async (name, html, prepare, to) => {
    if (name === "sidebar") await prepare();
    const arrive = await mountWithoutTarget(html(INNER_DIALOG));
    askToOpen();
    byId("ok").focus();

    await arrive();

    expect(document.activeElement).toBe(byId(to));
  });

  it.each([
    "alert-dialog",
    "command-palette",
    "confirm",
    "context-menu",
    "dialog",
    "drawer",
    "drawer, its overlay",
    "dropdown",
    "hover-card",
    "menu",
    "popover",
    "sidebar",
  ])("stays open in an element that takes over a place on screen: %s", async (name) => {
    if (name === "sidebar") setNarrow(true);
    const { html, show } = PLACES[name] as PlaceCase;
    await mount(html(""));
    if (name === "sidebar") call("sidebar", "open");
    else await show?.();
    const earlier = byId("place");
    const [attribute, value] = takeTarget();
    earlier.setAttribute(attribute, value);
    const successor = document.createElement("div");
    successor.id = "place";
    successor.setAttribute("role", "dialog");
    successor.setAttribute("aria-label", "Later");
    successor.innerHTML = INNER_DIALOG;
    earlier.before(successor);
    await tick();
    askToOpen();
    expectModal();
    const reports = recordDialog();

    successor.setAttribute(attribute, value);
    await tick();

    expect(gone(earlier)).toBe(true);
    expect(gone(successor)).toBe(false);
    expect(reports).toEqual([]);
    expectModal();
  });

  it("closes before the element joins the exit of a drawer, inert until the end", async () => {
    await mount(`
      <div id="root" data-controller="stimeo--drawer">
        <div role="dialog" aria-label="Outer" ${at("drawer", "panel")} hidden
             style="transition-property: opacity; transition-duration: 60s"></div>
        <div id="place">${INNER_DIALOG}</div>
      </div>`);
    call("drawer", "open");
    call("drawer", "close");
    askToOpen();
    expectModal();
    const reports = recordDialog();

    byId("place").setAttribute("data-stimeo--drawer-target", "overlay");
    await tick();

    expect(byId("place").inert).toBe(true);
    expect(byId("place").hidden).toBe(false);
    expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
    expectPageOperable();
  });
});

describe("a component turned off while it connects", () => {
  // The first style borrowed on a page follows its morphs from then on, for the page.
  beforeEach(() => {
    const lease = new StylePropertyLease("--first", leaseHost("test"));
    lease.write(document.body, "1");
    lease.return(document.body);
  });

  /** A palette that opens as it connects, over an empty region the page keeps beside its dialog. */
  const emptyBeside = (inside: string): string => `
    <div id="root" data-controller="stimeo--command-palette"
         data-stimeo--command-palette-open-value="true">
      <div role="dialog" aria-modal="true" aria-label="Commands"
           ${at("command-palette", "dialog")} hidden>
        <input aria-label="Search" ${at("command-palette", "input")}>
        <p ${at("command-palette", "option")}>Save</p>
      </div>
      <div id="place" ${at("command-palette", "empty")}>${inside}</div>
    </div>`;

  it.each<Case>([
    ...CONNECTING,
    ["command-palette, its empty region beside the dialog it opens", emptyBeside, nothing],
    // Its timer reports `play` as it starts, which a carousel that stays still never does.
    [
      "carousel, turning by itself",
      (PLACES.carousel as PlaceCase).html,
      () => {
        byId("root").setAttribute("data-stimeo--carousel-autoplay-value", "true");
        takeOver();
      },
    ],
  ])(
    "holds nothing and says nothing once a listener of a modal it closes does so: %s",
    async (_, html, prepare) => {
      await mountWithheld(html(INNER_DIALOG));
      await prepare();
      askToOpen();
      expectModal();

      await expectNothingLeftBy(application, (cut) => {
        byId("opener").parentElement?.addEventListener("stimeo--dialog:close", cut, { once: true });
      });

      expect(document.getElementById("modal")?.hidden).toBe(true);
      expectPageOperable();
    },
  );

  it.each<[name: string, target: string, prepare: () => unknown]>([
    ["command-palette", "dialog", nothing],
    ["drawer", "panel", nothing],
    ["sidebar", "panel", () => setNarrow(true)],
  ])(
    "holds nothing once focus moving into the surface it keeps open does so: %s",
    async (...row) => {
      const [name, target, prepare] = row;
      await mount(outerModal(name, target)(""));
      await prepare();
      call(name, "open");
      const held = document.activeElement as HTMLElement;
      expect(byId("place").contains(held)).toBe(true);

      await expectNothingLeftBy(application, (cut) => {
        held.addEventListener("focus", cut, { once: true });
      });

      expectPageOperable();
    },
  );

  it("leaves focus where the modal it closed returned it: command-palette, its empty region", async () => {
    await mountWithheld(emptyBeside(INNER_DIALOG));
    byId("outside").focus();
    byId("opener").dispatchEvent(new CustomEvent("ask"));
    expectModal();

    await expectNothingLeftBy(application, (cut) => {
      byId("opener").parentElement?.addEventListener("stimeo--dialog:close", cut, { once: true });
    });

    expect(document.activeElement).toBe(byId("outside"));
    expectPageOperable();
  });

  /** The surface as the page has it, without the modal inside and what that one holds `inert`. */
  const surface = (): string => {
    const copy = byId("root").cloneNode(true) as HTMLElement;
    copy.querySelector("#opener")?.parentElement?.remove();
    for (const element of copy.querySelectorAll("*")) {
      for (const name of element.getAttributeNames())
        if (/^inert$|-trap-inert/.test(name)) element.removeAttribute(name);
    }
    return copy.outerHTML;
  };

  it.each<[string, (inside: string) => string, () => unknown]>([
    ...OUTER_MODALS.map(([name, html, prepare]): Case => [name, html, prepare]),
    ["command-palette, starting open", outerModal("command-palette", "dialog"), nothing],
    [
      "drawer, starting open",
      outerModal("drawer", "panel", 'data-stimeo--drawer-open-value="true"'),
      nothing,
    ],
  ])("leaves its surface as it was at that moment: %s", async (_, html, prepare) => {
    const forms: { confirm?: unknown } = {};
    vi.stubGlobal("Turbo", { config: { forms } });
    await mountWithheld(html(INNER_DIALOG));
    await prepare();
    askToOpen();
    let left = "";

    await expectNothingLeftBy(application, (cut) => {
      const turnOff = () => {
        cut();
        left = surface();
      };
      byId("opener").parentElement?.addEventListener("stimeo--dialog:close", turnOff, {
        once: true,
      });
    });

    expect(byId("place").hidden).toBe(false);
    expect(surface()).toBe(left);
    expect(forms.confirm).toBeUndefined();
    expectPageOperable();
  });

  it("moves focus out of the region it hides, and lends the log no tabindex: stick-to-bottom", async () => {
    await mount(withheld((PLACES["stick-to-bottom"] as PlaceCase).html(INNER_DIALOG)));
    byId("place").hidden = false;
    askToOpen();
    expectModal();

    await expectNothingLeftBy(application, (cut) => {
      byId("opener").parentElement?.addEventListener("stimeo--dialog:close", cut, { once: true });
    });

    expect(byId("place").hidden).toBe(true);
    expect(document.activeElement).toBe(byId("outside"));
    expect(byId("root").hasAttribute("tabindex")).toBe(false);
  });

  const messages = (shown = ""): string => `
    <div id="root" data-controller="stimeo--flash" data-stimeo--flash-max-value="1">
      <div ${at("flash", "region")}>
        <p ${at("flash", "message")} ${shown}>One</p><p ${at("flash", "message")}>Two</p>
      </div>
    </div>`;
  const filtered = (PLACES.filter as PlaceCase).html("");

  const rotating = (PLACES.carousel as PlaceCase)
    .html("")
    .replace("data-controller", 'data-stimeo--carousel-autoplay-value="true" data-controller');

  /** A list with a row of an earlier selection, as a page restored from the cache has it. */
  const inherited = (PLACES["file-dropzone"] as PlaceCase)
    .html("")
    .replace(
      `${at("file-dropzone", "list")}>`,
      `${at("file-dropzone", "list")}><p data-stimeo--file-dropzone-generated></p>`,
    );
  const alone = (name: string): string =>
    `<div id="root" data-controller="stimeo--${name}">Text</div>`;

  it.each<[name: string, event: string, html: string, last?: string[]]>([
    // Its rotation ends with it, which it reports as it lets go of the page.
    ["carousel", "play", rotating, ["pause"]],
    ["file-dropzone", "reconcile", inherited],
    ["flash", "show", messages()],
    ["flash", "reconcile", messages("data-stimeo--flash-shown")],
    ["filter", "change", filtered],
    ["highlight", "start", alone("highlight")],
    ["reading-progress", "change", alone("reading-progress")],
  ])(
    "holds nothing and says nothing once a listener of its own report does so: %s %s",
    async (name, event, html, last) => {
      await mount(withheld(html));
      // Reading progress is measured on an element that takes up space.
      vi.spyOn(byId("root"), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 10, 10));
      await expectNothingLeftBy(
        application,
        (cut) => byId("root").addEventListener(`stimeo--${name}:${event}`, cut, { once: true }),
        last,
      );
    },
  );

  it("holds nothing once a listener of the clean state a move starts with does so: dirty-form", async () => {
    await mount(`<form id="root" data-controller="stimeo--dirty-form">
      <input id="name" name="name" aria-label="Name"></form>`);
    const name = byId("name") as HTMLInputElement;
    name.value = "Ada";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    expect(byId("root").getAttribute("data-dirty")).toBe("true");

    await expectNothingLeftBy(application, (cut) =>
      byId("root").addEventListener("stimeo--dirty-form:dirty", cut, { once: true }),
    );
  });
});

describe("a listener of a modal that a place closes", () => {
  /** Opens the inner dialog and runs `act` as it closes. */
  const onInnerClose = (act: () => unknown): void => {
    askToOpen();
    byId("opener").parentElement?.addEventListener("stimeo--dialog:close", act, { once: true });
  };

  it("moves a carousel further on, which the step in progress then leaves alone", async () => {
    await mountPlace(PLACES.carousel as PlaceCase);
    const third = byId("place").nextElementSibling?.cloneNode(true) as HTMLElement;
    byId("root").append(third);
    await tick();
    const indexes: number[] = [];
    byId("root").addEventListener("stimeo--carousel:change", (event) => {
      indexes.push((event as CustomEvent<{ index: number }>).detail.index);
    });
    onInnerClose(() => {
      call("carousel", "next");
      call("carousel", "next");
    });

    call("carousel", "next");

    expect(indexes).toEqual([2]);
    expect(gone(third)).toBe(false);
  });

  it("clears the filter, which keeps the item on screen", async () => {
    await mountPlace(PLACES.filter as PlaceCase);
    onInnerClose(() => {
      byId("token").setAttribute("aria-pressed", "false");
      call("filter", "apply");
    });

    await PLACES.filter?.leave();

    expect(gone(byId("place"))).toBe(false);
  });

  it("removes the row itself, which a nested form then leaves unreported", async () => {
    await mountPlace(PLACES["nested-form"] as PlaceCase);
    const heard: string[] = [];
    onPlaceEvent("nested-form", (type) => heard.push(type));
    byId("place").after(document.createElement("fieldset"));
    await tick();
    const flag = byId("place").querySelector("input") as HTMLInputElement;
    onInnerClose(() => byId("place").remove());

    byId("remove").click();

    expect(heard).toEqual([]);
    expect(flag.value).toBe("");
  });

  it.each<[string, () => unknown]>([
    ["bulk-select", () => check("row")],
    ["conditional-fields", () => check("more")],
    ["command-palette, its empty region", () => type("query", "zzz")],
    ["empty-state", () => byId("list").replaceChildren()],
    ["empty-state, its list", () => byId("place").insertAdjacentHTML("beforeend", ITEM)],
  ])("takes back what the place was going for, and the place stays: %s", async (name, act) => {
    const place = PLACES[name] as PlaceCase;
    await mountPlace(place);
    const heard: string[] = [];
    onPlaceEvent(name, (type) => heard.push(type));
    const written = vi.spyOn(byId("place"), "setAttribute");
    onInnerClose(act);

    if (name.startsWith("command-palette")) type("query", "app");
    else await place.leave();
    await tick();

    expect(byId("modal").hidden).toBe(true);
    expect(gone(byId("place"))).toBe(false);
    expect(written).not.toHaveBeenCalledWith("hidden", expect.anything());
    expect(heard).toEqual([]);
  });

  it("goes offline again, which leaves focus in the offline banner that stays", async () => {
    const place = PLACES["network-status"] as PlaceCase;
    await mountPlace(place);
    onInnerClose(() => place.show?.());

    await place.leave();

    expect(byId("place").hidden).toBe(false);
    expect(document.activeElement?.id).toBe("opener");
  });

  it("hears of the recovery banner that goes ahead of the offline banner that comes", async () => {
    const place = PLACES["network-status, back online"] as PlaceCase;
    await mountPlace(place);
    const next = `<p id="next" ${at("network-status", "offline")}>Offline</p>`;
    byId("root").insertAdjacentHTML("afterbegin", next);
    await tick();
    const shown = () => ["next", "place"].filter((id) => !byId(id).hidden);
    const seen: string[][] = [];
    onInnerClose(() => seen.push(shown()));

    await place.leave();

    expect(seen).toEqual([["place"]]);
    expect(shown()).toEqual(["next"]);
  });

  it("opens again as focus reaches the item, and closes with the group: tree-view", async () => {
    const place = PLACES["tree-view, collapsed by a page morph"] as PlaceCase;
    await mountPlace(place);
    askToOpen();
    const ask = () => byId("opener").dispatchEvent(new CustomEvent("ask"));
    byId("branch").addEventListener("focus", ask, { once: true });

    await place.leave();

    expect([byId("modal").hidden, byId("place").hidden]).toEqual([true, true]);
    expectPageOperable();
  });

  it("removes another row, which leaves a nested form with the fewest it keeps", async () => {
    await mountPlace(PLACES["nested-form"] as PlaceCase);
    byId("place").after(document.createElement("fieldset"));
    byId("root").setAttribute("data-stimeo--nested-form-min-value", "1");
    await tick();
    const heard: string[] = [];
    onPlaceEvent("nested-form", (type) => heard.push(type));
    onInnerClose(() => byId("place").nextElementSibling?.remove());

    byId("remove").click();

    expect(gone(byId("place"))).toBe(false);
    expect(heard).toEqual([]);
  });

  it("unloads the collapsible, which leaves the content as it was", async () => {
    await mountPlace(PLACES.collapsible as PlaceCase);
    const heard: string[] = [];
    onPlaceEvent("collapsible", (type) => heard.push(type));
    onInnerClose(() => application.unload("stimeo--collapsible"));

    call("collapsible", "toggle");

    expect(heard).toEqual([]);
    expect(byId("place").getAttribute("data-state")).toBe("open");
  });
});

describe("a listener of a modal inside a row that is removed", () => {
  /** Four rows or chips, `a` to `d`, each holding the inner dialog. */
  const FOUR: [identifier: string, name: string, slot: string, build: () => Promise<void>][] = [
    [
      "file-dropzone",
      "item",
      "name",
      async () => {
        await mount(PLACES["file-dropzone"]?.html(INNER_DIALOG) ?? "");
        choose("a", "b", "c", "d");
        await tick();
      },
    ],
    [
      "multi-select",
      "tag",
      "label",
      async () => {
        const options = chipOptions("multi-select", ["a", "b", "c", "d"]);
        await mount(chipField("multi-select", options, INNER_DIALOG));
      },
    ],
    [
      "tags-input",
      "tag",
      "label",
      async () => {
        await mount(PLACES["tags-input"]?.html(INNER_DIALOG) ?? "");
        for (const value of "abcd") {
          type("query", value);
          typeKey(byId("query"), "Enter");
        }
        await tick();
      },
    ],
  ];

  it.each(FOUR)(
    "removes the one ahead first, and focus goes to the neighbour all the same: %s",
    async (identifier, name, slot, build) => {
      await build();
      const [first, second] = rowsOf(identifier, name);
      onClosingIn(second, () => removeButton(identifier, first).click());

      removeButton(identifier, second).click();

      const left = rowsOf(identifier, name);
      const names = left.map((row) => row.querySelector(`[${at(identifier, slot)}]`)?.textContent);
      expect(names).toEqual(["c", "d"]);
      expect(document.activeElement).toBe(removeButton(identifier, left[0]));
      expectPageOperable();
    },
  );

  it.each(FOUR)(
    "removes the row itself, and focus stays with the neighbour it went to: %s",
    async (identifier, name, _, build) => {
      await build();
      const [first, second, third, fourth] = rowsOf(identifier, name);
      onClosingIn(second, () => removeButton(identifier, second).click());

      removeButton(identifier, second).click();

      expect(rowsOf(identifier, name)).toEqual([first, third, fourth]);
      expect(document.activeElement).toBe(removeButton(identifier, third));
      expectPageOperable();
    },
  );

  const uploads = PLACES["direct-upload"] as PlaceCase;
  const progress = (): string | null => byId("root").getAttribute("data-upload-progress");

  it.each<[string, () => unknown]>([
    [
      "turns the removal off",
      () => byId("root").setAttribute("data-stimeo--direct-upload-remove-on-done-value", "false"),
    ],
    ["turns the controller off", () => application.unload("stimeo--direct-upload")],
  ])("keeps a completed upload when it %s", async (_, act) => {
    await mountPlace(uploads);
    const row = byId("place");
    onClosingIn(row, act);

    uploads.leave();

    expect(row.isConnected).toBe(true);
    expect(byId("modal").hidden).toBe(true);
    expectPageOperable();
  });

  it("rebuilds an upload whose list went, which then keeps its new row", async () => {
    await mountPlace(uploads);
    onClosingIn(byId("place"), () => upload("initialize"));

    await PLACES["direct-upload, its list replaced"]?.leave();
    document.dispatchEvent(
      new CustomEvent("direct-upload:progress", { detail: { id: 1, progress: 40 } }),
    );

    expect(document.querySelectorAll("#place")).toHaveLength(1);
    expect(byId("place").getAttribute("aria-valuenow")).toBe("40");
    expect(progress()).toBe("40");
  });

  it("selects another option, which the chips rebuilt after a morph then show", async () => {
    const options = chipOptions("multi-select", ["apple"], ["pear"]);
    await mount(chipField("multi-select", options, INNER_DIALOG));
    const heard: string[] = [];
    for (const name of ["change", "reconcile"]) {
      byId("root").addEventListener(`stimeo--multi-select:${name}`, (event) => {
        const { values } = (event as CustomEvent<{ values: string[] }>).detail;
        heard.push(`${name} ${values}`);
      });
    }
    onClosingIn(byId("place"), () => call("multi-select", "toggleOption", byId("pear")));

    await PLACES["multi-select, the chip of an option a page morph deselects"]?.leave();

    expect(rowsOf("multi-select", "tag").map((chip) => chip.dataset.value)).toEqual(["pear"]);
    expect(heard).toEqual(["change pear"]);
  });

  it("clears a multi-select and selects anew, and the option toggled off is off", async () => {
    await mount(
      chipField("multi-select", chipOptions("multi-select", ["a", "b"], ["d"]), INNER_DIALOG),
    );
    const toggle = (id: string) => call("multi-select", "toggleOption", byId(id));
    onClosingIn(rowsOf("multi-select", "tag")[1], () => {
      for (const id of ["a", "b", "b", "d"]) toggle(id);
    });

    toggle("b");

    expect(chipState("multi-select")).toEqual({
      chips: ["d"],
      selected: ["d"],
      submitted: ["d"],
    });
  });

  it("removes the chip of an option its page always puts back, which then has one chip", async () => {
    await mount(
      chipField("multi-select", chipOptions("multi-select", ["a", "b", "c"]), INNER_DIALOG),
    );
    const toggle = () => call("multi-select", "toggleOption", byId("b"));
    byId("root").addEventListener("stimeo--multi-select:change", () => {
      if (byId("b").getAttribute("aria-selected") === "false") toggle();
    });
    const chip = rowsOf("multi-select", "tag")[1];
    onClosingIn(chip, () => removeButton("multi-select", chip).click());

    toggle();

    expect(chipState("multi-select")).toEqual({
      chips: ["a", "c", "b"],
      selected: ["a", "b", "c"],
      submitted: ["a", "b", "c"],
    });
  });

  it("turns a multi-select off as another container of chips takes over", async () => {
    await mountPlace(PLACES["multi-select, a chip"] as PlaceCase);
    onClosingIn(byId("place"), () => application.unload("stimeo--multi-select"));

    byId("chips").insertAdjacentHTML("beforebegin", `<div ${at("multi-select", "tags")}></div>`);
    await tick();

    expect(byId("modal").hidden).toBe(true);
    expect(byId("chips").hasAttribute("inert")).toBe(false);
    expectPageOperable();
  });

  it("turns a multi-select off, which leaves the container that takes over to the page", async () => {
    await mountPlace(PLACES["multi-select, a chip"] as PlaceCase);
    onClosingIn(byId("place"), () => application.unload("stimeo--multi-select"));

    byId("chips").insertAdjacentHTML(
      "beforebegin",
      `<div ${at("multi-select", "tags")}><span id="next" ${at("multi-select", "tag")}>
         <button type="button" ${at("multi-select", "remove")}>×</button></span></div>`,
    );
    await tick();
    press(removeButton("multi-select", byId("next")), "Delete");

    expect(byId("next").isConnected).toBe(true);
  });

  it("turns a tags-input off as it connects, which leaves its tags to the page", async () => {
    await mount(`
      <div id="root" data-later="stimeo--tags-input">
        <div ${at("tags-input", "tags")}>
          <span id="tag" data-value="a" ${at("tags-input", "tag")}>a
            <button type="button" aria-label="Remove a" ${at("tags-input", "remove")}>×</button></span>
        </div>
        <div id="place" ${at("tags-input", "tags")}>${INNER_DIALOG}</div>
        <input aria-label="Tag" ${at("tags-input", "input")}>
      </div>`);
    onClosingIn(byId("place"), () => application.unload("stimeo--tags-input"));

    byId("root").setAttribute("data-controller", "stimeo--tags-input");
    await tick();
    expect(byId("modal").hidden).toBe(true);
    press(removeButton("tags-input", byId("tag")), "Delete");

    expect(byId("tag").isConnected).toBe(true);
  });

  it("turns a toast off as it connects, which leaves no timer to end its toasts", async () => {
    await mount(`
      <div id="root" data-later="stimeo--toast" data-stimeo--toast-duration-value="5000">
        <ol ${at("toast", "list")}><li ${at("toast", "item")}><button id="undo">Undo</button></li></ol>
        <ol id="place" ${at("toast", "list")}>${INNER_DIALOG}</ol>
      </div>`);
    onClosingIn(byId("place"), () => application.unload("stimeo--toast"));
    vi.useFakeTimers();

    byId("root").setAttribute("data-controller", "stimeo--toast");
    await vi.advanceTimersByTimeAsync(0);
    byId("undo").focus();
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();

    expect(byId("modal").hidden).toBe(true);
    expect(document.activeElement).toBe(byId("undo"));
  });

  it("turns a toast off as it connects, which leaves focus in a toast over the limit", async () => {
    await mount(`
      <div id="root" data-later="stimeo--toast" data-stimeo--toast-max-value="1">
        <ol ${at("toast", "list")}>
          <li ${at("toast", "item")}><button id="undo">Undo</button></li><li ${at("toast", "item")}></li>
        </ol>
        <ol id="place" ${at("toast", "list")}>${INNER_DIALOG}</ol>
      </div>`);
    byId("undo").focus();
    byId("opener").dispatchEvent(new CustomEvent("ask"));
    byId("place").addEventListener(
      "stimeo--dialog:close",
      () => application.unload("stimeo--toast"),
      { once: true },
    );

    byId("root").setAttribute("data-controller", "stimeo--toast");
    await tick();

    expect(byId("modal").hidden).toBe(true);
    expect(rowsOf("toast", "item")).toHaveLength(2);
    expect(document.activeElement).toBe(byId("undo"));
  });

  it("turns a multi-select off, which leaves its chips as they were", async () => {
    await mountPlace(PLACES["multi-select, a chip"] as PlaceCase);
    const chip = byId("place");
    onClosingIn(chip, () => application.unload("stimeo--multi-select"));

    await PLACES["multi-select, the chip of an option a page morph deselects"]?.leave();

    expect(chip.isConnected).toBe(true);
  });

  const portal = PLACES["portal, its content replaced"] as PlaceCase;

  it.each<[string, () => unknown]>([
    ["leaves the page", () => byId("root").remove()],
    ["is turned off", () => byId("root").removeAttribute("data-controller")],
  ])("goes with a portal that %s, saying nothing and moving no focus", async (_, leave) => {
    await mountPlace(portal);
    askToOpen();
    expectModal();
    const reports = recordDialog();
    const focused: unknown[] = [];
    document.addEventListener("focusin", ({ target }) => focused.push(target), {
      signal: listening.signal,
    });

    leave();
    await tick();

    expect(document.getElementById("place")).toBeNull();
    expect(reports).toEqual([]);
    expect(focused).toEqual([]);
    expectPageOperable();
  });

  it("keeps what a portal shows when it takes the arriving content away", async () => {
    await mountPlace(portal);
    const shown = byId("place");
    onClosingIn(shown, () => byId("root").replaceChildren());

    await portal.leave();

    expect(shown.isConnected).toBe(true);
  });
});

describe("a modal inside content a portal gives back", () => {
  const portal = PLACES["portal, its content replaced"] as PlaceCase;
  const replace = async (): Promise<void> => {
    byId("root").setAttribute("data-stimeo--portal-restore-value", "true");
    askToOpen();
    await portal.leave();
  };

  it("closes, and says so, before the content goes back to its place", async () => {
    await mountPlace(portal);
    const reports = recordDialog();

    await replace();

    expect(reports.slice(1)).toEqual([{ type: "close", reason: "container", shown: true }]);
    expect(byId("root").contains(byId("place"))).toBe(true);
    expect(byId("modal").hidden).toBe(true);
  });

  it("hands focus to the page when that place has gone", async () => {
    await mountPlace(portal);
    byId("root").replaceChildren();

    await replace();

    expect(document.getElementById("place")).toBeNull();
    expect(document.activeElement).toBe(byId("outside"));
  });
});

describe("a modal inside a chip the page served, open before its field connects", () => {
  const authored = `<div id="authored" data-value="apple" ${at("multi-select", "tag")}>
    ${INNER_DIALOG}</div>`;
  const connect = async (act: () => unknown): Promise<HTMLElement> => {
    const options = chipOptions("multi-select", ["apple"], ["pear"]);
    const html = chipField("multi-select", options, "");
    await mount(html.replace('data-controller="', 'data-later="'));
    byId("chips").innerHTML = authored;
    await tick();
    const chip = byId("authored");
    onClosingIn(chip, act);
    byId("root").setAttribute("data-controller", "stimeo--multi-select");
    await tick();
    return chip;
  };

  it("closes, and focus goes to the input, as the chip is built anew", async () => {
    const act = vi.fn();
    const chip = await connect(act);

    expect(act).toHaveBeenCalledTimes(1);
    expect(chip.isConnected).toBe(false);
    expect(rowsOf("multi-select", "tag")).toHaveLength(1);
    expect(document.activeElement).toBe(byId("query"));
    expectPageOperable();
  });

  it("lets its listener select another option first", async () => {
    await connect(() => byId("pear").setAttribute("aria-selected", "true"));
    const values = rowsOf("multi-select", "tag").map((chip) => chip.dataset.value);
    expect(values).toEqual(["apple", "pear"]);
  });

  it("lets its listener rename the option first", async () => {
    await connect(() => {
      byId("apple").textContent = "Fuji";
    });
    const [chip] = rowsOf("multi-select", "tag");
    expect(chip?.querySelector(`[${at("multi-select", "label")}]`)?.textContent).toBe("Fuji");
  });

  it("leaves the submitted values to the page where its listener turns the field off", async () => {
    const chip = await connect(() => application.unload("stimeo--multi-select"));

    expect(chip.isConnected).toBe(true);
    expect(chipState("multi-select").submitted).toEqual([]);
  });
});

describe("content that is no longer on its way out", () => {
  it("is known as such when a listener of the collapsible shows it again itself", async () => {
    await mountPlace(PLACES.collapsible as PlaceCase);
    onPlaceEvent("collapsible", () => byId("place").setAttribute("data-state", "open"));
    call("collapsible", "toggle");
    expect(isLeaving(byId("place"))).toBe(false);
  });

  it("is known as such once a collapsible that starts closed has hidden it", async () => {
    const { html } = PLACES.collapsible as PlaceCase;
    const closed = html("")
      .replace('data-state="open"', 'data-state="closed"')
      .replace('aria-expanded="true"', 'aria-expanded="false"');
    await mount(closed);
    expect(gone(byId("place"))).toBe(true);
    expect(isLeaving(byId("place"))).toBe(false);
  });

  it("is known as such on the backdrop of a sidebar that closes without its panel", async () => {
    setNarrow(true);
    const backdrop = `<div id="backdrop" ${at("sidebar", "backdrop")} hidden></div></div>`;
    await mount(sidebar("").replace(/<\/div>\s*$/, backdrop));
    call("sidebar", "open");
    expect(gone(byId("backdrop"))).toBe(false);
    byId("place").remove();
    await tick();

    call("sidebar", "close");

    expect(gone(byId("backdrop"))).toBe(true);
    expect(isLeaving(byId("backdrop"))).toBe(false);
  });
});
