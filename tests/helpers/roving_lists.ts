/* The components that are one Tab stop, each as the page renders it with the items `a` to `c`. */

import { focusableOf, MORPHED_LISTS, type MorphedList, NAMES } from "./morphed_lists";

/** A page with a component that has its Tab stop on the item `a` until the user moves it. */
export interface RovingList {
  readonly html: string;
  /** The id of the element that has the Tab stop where the user is on the item `c`. */
  readonly focused: string;
}

const at = (name: string, part: string) => `data-stimeo--${name}-target="${part}"`;
/** Those of the lists above whose items share one Tab stop. */
const NAMED = [
  "toggle-group",
  "roving",
  "toolbar",
  "radio-group",
  "tree-view",
  "carousel picker",
  "data-grid",
  "tabs",
  "rating",
  "theme",
  "calendar",
  "date-range-picker",
] as const;

/** The components by name; the word behind a space tells which part of it is meant. */
export const ROVING_LISTS: Readonly<Record<string, RovingList>> = {
  ...Object.fromEntries(
    NAMED.map((name) => {
      const list = MORPHED_LISTS[name] as MorphedList;
      return [name, { html: list.page(NAMES), focused: focusableOf(list, "c") }];
    }),
  ),
  menubar: {
    focused: "c",
    html: `<ul role="menubar" aria-label="List" data-controller="stimeo--menubar">${NAMES.map(
      (name) => `<li role="none"><button id="${name}" type="button" role="menuitem"
        aria-haspopup="true" aria-expanded="false" aria-controls="menu-${name}"
        ${at("menubar", "top")}>${name}</button>
        <ul id="menu-${name}" role="menu" aria-label="${name}" hidden ${at("menubar", "menu")}>
        <li role="none"><button type="button" role="menuitem" tabindex="-1">Item</button></li></ul></li>`,
    ).join("")}</ul>`,
  },
  "tags-input": {
    focused: "remove-c",
    html: `<div data-controller="stimeo--tags-input"><ul aria-label="List" ${at("tags-input", "tags")}>${NAMES.map(
      (
        name,
        index,
      ) => `<li data-value="${name}" ${at("tags-input", "tag")}><button id="remove-${name}"
        type="button" tabindex="${index === 0 ? 0 : -1}" aria-label="Remove ${name}"
        ${at("tags-input", "remove")}>x</button></li>`,
    ).join("")}</ul><input aria-label="Tag" ${at("tags-input", "input")}></div>`,
  },
};
