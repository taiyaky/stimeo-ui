/*
 * The lists that send the focus on as a Turbo morph takes the item that has it, each as the page
 * renders it with some of its items, or with one of them hidden.
 */

/** A list of a component, for the tests of where the focus goes as a morph takes its item. */
export interface MorphedList {
  /** The page with the items `names`, `hidden` one of them. */
  readonly page: (names: readonly string[], hidden?: string) => string;
  /** Whether the focus goes to what is chosen, which is `a`, and not to a neighbour. */
  readonly next?: "chosen";
  /** The id of the element of an item that takes the focus. */
  readonly focusable?: (name: string) => string;
}

/** The items of a {@link MorphedList}. */
export const NAMES: readonly string[] = ["a", "b", "c"];
const at = (name: string, part: string) => `data-stimeo--${name}-target="${part}"`;
const isHidden = (name: string, hidden: string | undefined) => (name === hidden ? "hidden" : "");
/** The items of a list as buttons. */
const buttons =
  (
    component: string,
    part: string,
    attributes: (name: string, index: number) => string = () => "",
  ) =>
  (names: readonly string[], hidden?: string): string =>
    names
      .map(
        (name) => `<button id="${name}" type="button" ${isHidden(name, hidden)}
          ${at(component, part)} ${attributes(name, NAMES.indexOf(name))}>${name}</button>`,
      )
      .join("");
/** The rows of a month, each with seven days, the first of May 2026 the sixth of them. */
const weeks =
  (component: string, part: string) =>
  (names: readonly string[], hidden?: string): string =>
    names
      .map((name) => {
        const days = [0, 1, 2, 3, 4, 5, 6].map(
          (day) =>
            `<td id="${name}${day}" role="gridcell" tabindex="-1" ${at(component, part)}></td>`,
        );
        return `<tr id="${name}" role="row" ${isHidden(name, hidden)}>${days.join("")}</tr>`;
      })
      .join("");

/** The lists by the component they are of. The months are those of May 2026. */
export const MORPHED_LISTS: Readonly<Record<string, MorphedList>> = {
  "toggle-group": {
    page: (...items) => `<div role="group" aria-label="List" data-controller="stimeo--toggle-group">
      ${buttons("toggle-group", "item", (name) => `aria-pressed="false" data-value="${name}"`)(...items)}</div>`,
  },
  roving: {
    page: (...items) =>
      `<div data-controller="stimeo--roving">${buttons("roving", "item")(...items)}</div>`,
  },
  toolbar: {
    page: (...items) => `<div role="toolbar" aria-label="List" data-controller="stimeo--toolbar">
      ${buttons("toolbar", "control")(...items)}</div>`,
  },
  "radio-group": {
    page: (
      ...items
    ) => `<div role="radiogroup" aria-label="List" data-controller="stimeo--radio-group">
      ${buttons("radio-group", "radio", (name) => `role="radio" aria-checked="${name === "a"}" data-value="${name}"`)(...items)}</div>`,
  },
  "tree-view": {
    page: (names, hidden) => `<ul role="tree" aria-label="List" data-controller="stimeo--tree-view">
      ${names.map((name) => `<li id="${name}" role="treeitem" ${isHidden(name, hidden)} ${at("tree-view", "item")}><span>${name}</span></li>`).join("")}</ul>`,
  },
  pagination: {
    page: (...items) => `<nav aria-label="List" data-controller="stimeo--pagination"
      data-stimeo--pagination-page-value="1" data-stimeo--pagination-total-value="${items[0].length}">
      <button type="button" ${at("pagination", "prev")}>Previous</button>
      ${buttons("pagination", "page", (_, index) => `data-page="${index + 1}"`)(...items)}
      <button type="button" ${at("pagination", "next")}>Next</button></nav>`,
  },
  "carousel picker": {
    page: (...items) => `<section aria-label="List" data-controller="stimeo--carousel">
      <div ${at("carousel", "viewport")}>${items[0].map((name) => `<div id="slide-${name}" ${at("carousel", "slide")}>${name}</div>`).join("")}</div>
      <div role="tablist" aria-label="Slides">${buttons("carousel", "picker", () => 'role="tab"')(...items)}</div></section>`,
  },
  stepper: {
    page: (names, hidden) => `<ol aria-label="List" data-controller="stimeo--stepper">
      ${names.map((name) => `<li id="step-${name}" ${isHidden(name, hidden)} ${at("stepper", "step")}><button id="${name}" type="button">${name}</button></li>`).join("")}</ol>`,
  },
  "bulk-select": {
    page: (names, hidden) => `<div data-controller="stimeo--bulk-select">
      <input type="checkbox" aria-label="All" ${at("bulk-select", "all")}>
      ${names.map((name) => `<p id="row-${name}" ${isHidden(name, hidden)}><input id="${name}" type="checkbox" aria-label="${name}" ${at("bulk-select", "item")}></p>`).join("")}</div>`,
  },
  "data-grid": {
    page: (
      names,
      hidden,
    ) => `<table role="grid" aria-label="List" data-controller="stimeo--data-grid"><tbody>
      ${names.map((name) => `<tr id="row-${name}" role="row" data-value="${name}" ${isHidden(name, hidden)} ${at("data-grid", "row")}><td id="first-${name}" role="gridcell" ${at("data-grid", "cell")}>1</td><td id="${name}" role="gridcell" ${at("data-grid", "cell")}>2</td></tr>`).join("")}</tbody></table>`,
  },
  tabs: {
    next: "chosen",
    page: (
      ...items
    ) => `<div data-controller="stimeo--tabs"><div role="tablist" aria-label="List" ${at("tabs", "list")}>
      ${buttons("tabs", "tab", (name) => `role="tab" aria-controls="panel-${name}"`)(...items)}</div>
      ${items[0].map((name) => `<div id="panel-${name}" role="tabpanel" aria-labelledby="${name}" ${at("tabs", "panel")}>${name}</div>`).join("")}</div>`,
  },
  rating: {
    next: "chosen",
    page: (
      names,
      hidden,
    ) => `<div role="radiogroup" aria-label="List" data-controller="stimeo--rating" data-stimeo--rating-value-value="1">
      ${names.map((name) => `<span id="${name}" role="radio" aria-checked="false" ${isHidden(name, hidden)} ${at("rating", "symbol")}>${name}</span>`).join("")}</div>`,
  },
  theme: {
    next: "chosen",
    page: (...items) => `<div role="radiogroup" aria-label="List" data-controller="stimeo--theme">
      ${buttons("theme", "option", (_, index) => `role="radio" aria-checked="false" data-value="${["system", "light", "dark"][index]}"`)(...items)}</div>`,
  },
  calendar: {
    next: "chosen",
    focusable: (name) => `${name}5`,
    page: (
      ...items
    ) => `<div data-controller="stimeo--calendar" data-stimeo--calendar-month-value="2026-05">
      <table role="grid" aria-label="List"><tbody ${at("calendar", "grid")}>
      ${weeks("calendar", "day")(...items)}</tbody></table></div>`,
  },
  "date-range-picker": {
    next: "chosen",
    focusable: (name) => `${name}5`,
    page: (...items) => `<div data-controller="stimeo--date-range-picker">
      <table role="grid" aria-label="List"><tbody ${at("date-range-picker", "grid")}>
      ${weeks("date-range-picker", "cell")(...items)}</tbody></table></div>`,
  },
};

/** The items the focus is sent on from: one that is chosen leaves that to the component. */
export const goneFrom = ({ next }: MorphedList): readonly string[] =>
  next === "chosen" ? NAMES.slice(1) : NAMES;

/** The item the focus is on after `gone` went. */
export const nextTo = ({ next }: MorphedList, gone: string): string =>
  next === "chosen" ? "a" : (NAMES[NAMES.indexOf(gone) + 1] ?? "b");

/** The id of the element that takes the focus in the item `name`. */
export const focusableOf = ({ focusable }: MorphedList, name: string): string =>
  focusable?.(name) ?? name;
