import { byId } from "./dom";
import { press } from "./keyboard";

/*
 * What Escape closes, one level for each press: the overlays, the popup lists, and the two
 * places that answer the key while focus is inside them, `toast` and `dismissible`. A suite
 * nests one kind in another, or in a place of its own, and expects the inner one to close
 * alone. Adding a kind here extends every such sweep.
 */

/** One kind of layer, or of place, that Escape closes. */
export interface LayerKind {
  kind: string;
  /** Whether this kind can wrap arbitrary overlay content (usable as outer). */
  container: boolean;
  /** Markup with `${p}-overlay` as the overlay region; `slot` is injected inside it. */
  markup: (p: string, slot: string) => string;
  /** Opens the layer; for an inner layer this runs with the outer already open. */
  open: (p: string) => void;
  isOpen: (p: string) => boolean;
}

/** Focuses then clicks, mirroring a real pointer/keyboard activation order. */
const focusClick = (id: string): void => {
  byId(id).focus();
  byId(id).click();
};

/** A field with a popup list of its own, opened from the keyboard. */
const listField = (identifier: "combobox" | "multi-select"): LayerKind => ({
  kind: identifier,
  container: false,
  markup: (p) => `
    <div data-controller="stimeo--${identifier}">
      <ul data-stimeo--${identifier}-target="tags" aria-label="Selected"></ul>
      <input id="${p}-trigger" type="text" role="combobox" aria-expanded="false" autocomplete="off"
             aria-autocomplete="list" aria-controls="${p}-overlay" aria-label="Fruit"
             data-stimeo--${identifier}-target="input"
             data-action="keydown->stimeo--${identifier}#onKeydown">
      <ul id="${p}-overlay" role="listbox" aria-label="Fruit" hidden
          data-stimeo--${identifier}-target="list">
        <li role="option" aria-selected="false" data-value="apple"
            data-stimeo--${identifier}-target="option">Apple</li>
      </ul>
    </div>`,
  open: (p) => void press(byId(`${p}-trigger`), "ArrowDown"),
  isOpen: (p) => !byId(`${p}-overlay`).hidden,
});

/** Whether a place that leaves the page, or hides, is still there. */
const stays = (p: string): boolean => {
  const place = document.getElementById(`${p}-overlay`);
  return place !== null && !place.hidden;
};

export const KINDS: readonly LayerKind[] = [
  {
    kind: "dialog",
    container: true,
    markup: (p, slot) => `
      <div data-controller="stimeo--dialog">
        <button id="${p}-trigger" data-stimeo--dialog-target="trigger"
                data-action="stimeo--dialog#open">Open</button>
        <div id="${p}-overlay" data-stimeo--dialog-target="dialog" role="dialog"
             aria-modal="true" aria-label="Dialog" hidden>
          <button id="${p}-inside">Control</button>
          ${slot}
        </div>
      </div>`,
    open: (p) => focusClick(`${p}-trigger`),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
  },
  {
    kind: "dropdown",
    container: true,
    markup: (p, slot) => `
      <div data-controller="stimeo--dropdown">
        <button id="${p}-trigger" data-stimeo--dropdown-target="trigger"
                data-action="stimeo--dropdown#toggle">Menu</button>
        <div id="${p}-overlay" data-stimeo--dropdown-target="menu" hidden>
          <button id="${p}-inside">Item</button>
          ${slot}
        </div>
      </div>`,
    open: (p) => focusClick(`${p}-trigger`),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
  },
  {
    kind: "popover",
    container: true,
    markup: (p, slot) => `
      <div data-controller="stimeo--popover">
        <button id="${p}-trigger" data-stimeo--popover-target="trigger"
                aria-haspopup="dialog" aria-expanded="false" aria-controls="${p}-overlay"
                data-action="click->stimeo--popover#toggle">Edit</button>
        <div id="${p}-overlay" data-stimeo--popover-target="panel" role="dialog"
             aria-label="Edit" hidden>
          <button id="${p}-inside">Control</button>
          ${slot}
        </div>
      </div>`,
    open: (p) => focusClick(`${p}-trigger`),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
  },
  {
    kind: "menu",
    container: true,
    markup: (p, slot) => `
      <div data-controller="stimeo--menu">
        <button id="${p}-trigger" data-stimeo--menu-target="trigger"
                data-action="click->stimeo--menu#toggle keydown->stimeo--menu#onTriggerKeydown"
                aria-haspopup="menu" aria-expanded="false" aria-controls="${p}-overlay">Actions</button>
        <ul id="${p}-overlay" role="menu" aria-labelledby="${p}-trigger"
            data-stimeo--menu-target="menu" hidden>
          <li role="none">
            <button id="${p}-inside" role="menuitem" tabindex="-1"
                    data-stimeo--menu-target="item"
                    data-action="click->stimeo--menu#activate
                                 keydown->stimeo--menu#onItemKeydown">Rename</button>
          </li>
          <li role="none">${slot}</li>
        </ul>
      </div>`,
    open: (p) => focusClick(`${p}-trigger`),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
  },
  {
    kind: "navigation-menu",
    container: true,
    markup: (p, slot) => `
      <nav data-controller="stimeo--navigation-menu" aria-label="Main">
        <ul>
          <li>
            <button id="${p}-trigger" data-stimeo--navigation-menu-target="trigger"
                    aria-expanded="false" aria-controls="${p}-overlay"
                    data-action="click->stimeo--navigation-menu#toggle">Products</button>
            <div id="${p}-overlay" data-stimeo--navigation-menu-target="panel" hidden>
              <a id="${p}-inside" href="/a">Product A</a>
              ${slot}
            </div>
          </li>
        </ul>
      </nav>`,
    open: (p) => focusClick(`${p}-trigger`),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
  },
  {
    kind: "menubar",
    container: true,
    markup: (p, slot) => `
      <div data-controller="stimeo--menubar" role="menubar" aria-label="Main">
        <button id="${p}-trigger" role="menuitem" aria-haspopup="menu" aria-expanded="false"
                aria-controls="${p}-overlay" data-stimeo--menubar-target="top"
                data-action="click->stimeo--menubar#toggle
                             keydown->stimeo--menubar#onTopKeydown">File</button>
        <ul id="${p}-overlay" role="menu" aria-label="File" hidden
            data-stimeo--menubar-target="menu">
          <li role="none">
            <button id="${p}-inside" role="menuitem" tabindex="-1"
                    data-stimeo--menubar-target="item"
                    data-action="click->stimeo--menubar#activate
                                 keydown->stimeo--menubar#onItemKeydown">New</button>
          </li>
          <li role="none">${slot}</li>
        </ul>
      </div>`,
    open: (p) => focusClick(`${p}-trigger`),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
  },
  {
    kind: "context-menu",
    container: true,
    markup: (p, slot) => `
      <div data-controller="stimeo--context-menu">
        <div id="${p}-trigger" data-stimeo--context-menu-target="region" tabindex="0"
             role="group" aria-controls="${p}-overlay"
             data-action="contextmenu->stimeo--context-menu#open
                          keydown->stimeo--context-menu#onRegionKeydown">Area</div>
        <ul id="${p}-overlay" role="menu" data-stimeo--context-menu-target="menu" hidden>
          <li role="none">
            <button id="${p}-inside" role="menuitem" tabindex="-1"
                    data-stimeo--context-menu-target="item"
                    data-action="click->stimeo--context-menu#activate
                                 keydown->stimeo--context-menu#onItemKeydown">Copy</button>
          </li>
          <li role="none">${slot}</li>
        </ul>
      </div>`,
    // Pointer invocation: a real right-click dispatches `contextmenu` at the
    // pointer position; the controller consumes it and focuses the first item.
    open: (p) =>
      byId(`${p}-trigger`).dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 8, clientY: 8 }),
      ),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
  },
  {
    kind: "tooltip",
    container: false,
    markup: (p) => `
      <span data-controller="stimeo--tooltip">
        <button id="${p}-trigger" data-stimeo--tooltip-target="trigger" aria-describedby="${p}-overlay"
                data-action="mouseenter->stimeo--tooltip#show">Help</button>
        <span id="${p}-overlay" role="tooltip" data-stimeo--tooltip-target="content" hidden>Hint</span>
      </span>`,
    // Hover-shown: focus stays wherever the outer layer put it, which is the
    // hardest shape to get right (a stale focus under a newer layer).
    open: (p) =>
      byId(`${p}-trigger`).dispatchEvent(new MouseEvent("mouseenter", { bubbles: true })),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
  },
  {
    kind: "hover-card",
    container: false,
    markup: (p) => `
      <span data-controller="stimeo--hover-card" data-stimeo--hover-card-open-delay-value="0">
        <a id="${p}-trigger" href="/u" data-stimeo--hover-card-target="trigger"
           aria-expanded="false" aria-controls="${p}-overlay"
           data-action="mouseenter->stimeo--hover-card#open mouseleave->stimeo--hover-card#close">@user</a>
        <div id="${p}-overlay" data-stimeo--hover-card-target="card" hidden>Profile</div>
      </span>`,
    open: (p) => byId(`${p}-trigger`).dispatchEvent(new Event("mouseenter")),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
  },
  listField("combobox"),
  listField("multi-select"),
  {
    kind: "listbox",
    container: false,
    markup: (p) => `
      <div data-controller="stimeo--listbox">
        <button type="button" id="${p}-trigger" aria-haspopup="listbox" aria-expanded="false"
                aria-controls="${p}-overlay" data-stimeo--listbox-target="trigger"
                data-action="click->stimeo--listbox#toggle
                             keydown->stimeo--listbox#onTriggerKeydown">Fruit</button>
        <ul id="${p}-overlay" role="listbox" aria-label="Fruit" hidden
            data-stimeo--listbox-target="list">
          <li role="option" aria-selected="false" data-value="apple"
              data-stimeo--listbox-target="option">Apple</li>
        </ul>
      </div>`,
    open: (p) => void press(byId(`${p}-trigger`), "ArrowDown"),
    isOpen: (p) => !byId(`${p}-overlay`).hidden,
  },
  {
    // Always on screen here: focus inside it is what gives it the press.
    kind: "toast",
    container: true,
    markup: (p, slot) => `
      <div data-controller="stimeo--toast" data-stimeo--toast-duration-value="0">
        <ol data-stimeo--toast-target="list">
          <li id="${p}-overlay" data-stimeo--toast-target="item">
            <button type="button" id="${p}-inside" data-toast-dismiss>Dismiss</button>
            ${slot}
          </li>
        </ol>
      </div>`,
    open: (p) => byId(`${p}-inside`).focus(),
    isOpen: stays,
  },
  {
    kind: "dismissible",
    container: true,
    markup: (p, slot) => `
      <div id="${p}-overlay" data-controller="stimeo--dismissible"
           data-stimeo--dismissible-close-on-escape-value="true">
        <button type="button" id="${p}-inside"
                data-action="stimeo--dismissible#dismiss">Dismiss</button>
        ${slot}
      </div>`,
    open: (p) => byId(`${p}-inside`).focus(),
    isOpen: stays,
  },
];
