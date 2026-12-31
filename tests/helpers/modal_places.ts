import { expect } from "vitest";
import { controllersMatching } from "./controller_sources";
import { byId, query } from "./dom";

/*
 * A modal inside a place that goes: the content a component hides, or leaves on screen while
 * its exit transition runs, holds an open dialog. The place closes the dialog before it goes,
 * so the page the dialog had made `inert` and locked is operable again, and a dialog asked to
 * open inside a place that has gone stays closed and says nothing.
 */

/** The dialog every place holds. */
export const INNER_DIALOG = `
  <div data-controller="stimeo--dialog">
    <button type="button" id="opener" data-action="ask->stimeo--dialog#open">Open</button>
    <div id="modal" role="dialog" aria-modal="true" aria-label="Inner"
         data-stimeo--dialog-target="dialog" hidden>
      <button type="button" id="ok" data-action="stimeo--dialog#close">OK</button>
    </div>
  </div>`;

/** A control of the page around the place: background while a modal is open. */
export const OUTSIDE = '<button type="button" id="outside">Outside</button>';

/** The attribute that makes an element the `target` of `identifier`. */
export const at = (identifier: string, target: string): string =>
  `data-stimeo--${identifier}-target="${target}"`;

/** The template of the row or chip `identifier` builds for each value, with `inside` in it. */
export const rowTemplate = (
  identifier: string,
  name: string,
  slot: string,
  inside: string,
): string => `
  <template ${at(identifier, `${name}Template`)}>
    <div id="place" ${at(identifier, name)}>
      <span ${at(identifier, slot)}></span>${inside}
      <button type="button" id="remove" aria-label="Remove {${slot}}"
              ${at(identifier, "remove")}>×</button>
    </div>
  </template>`;

/** A field that shows a chip for each option selected in the markup. */
export const chipField = (identifier: string, options: string, inside: string): string => `
  <div id="root" data-controller="stimeo--${identifier}">
    <div id="chips" ${at(identifier, "tags")}></div>
    <input id="query" role="combobox" aria-expanded="false" aria-controls="list"
           aria-label="Fruit" ${at(identifier, "input")}
           data-action="input->stimeo--${identifier}#filter
                        keydown->stimeo--${identifier}#onKeydown
                        focus->stimeo--${identifier}#open">
    <ul id="list" role="listbox" aria-label="Fruit" ${at(identifier, "list")} hidden>${options}</ul>
    <div id="fields" ${at(identifier, "fields")}></div>
    ${rowTemplate(identifier, "tag", "label", inside)}
  </div>`;

/** The options of a {@link chipField}, by the id each has, which is its value too. */
export const chipOptions = (identifier: string, selected: string[], others: string[] = []) =>
  [...selected, ...others]
    .map(
      (value) => `<li id="${value}" role="option" aria-selected="${selected.includes(value)}"
                      data-value="${value}" ${at(identifier, "option")}>${value}</li>`,
    )
    .join("");

/** The rows or chips `identifier` shows, in order; `name` is their target. */
export const rowsOf = (identifier: string, name: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(`[${at(identifier, name)}]`),
];

/** The values a {@link chipField} shows as chips, holds as selected options, and submits. */
export const chipState = (identifier: string) => ({
  chips: rowsOf(identifier, "tag").map((chip) => chip.dataset.value),
  selected: [...document.querySelectorAll("#list [aria-selected=true]")].map(({ id }) => id),
  submitted: [...document.querySelectorAll<HTMLInputElement>("#fields input")].map(
    ({ value }) => value,
  ),
});

/** The remove button of a row or chip. */
export const removeButton = (identifier: string, row: HTMLElement | undefined): HTMLElement =>
  query(`[${at(identifier, "remove")}]`, row);

/** Opens the inner dialog of `row`, and runs `act` as it closes. */
export function onClosingIn(row: HTMLElement | undefined, act: (event: Event) => unknown): void {
  const opener = query("#opener", row);
  askToOpen(opener);
  opener.parentElement?.addEventListener("stimeo--dialog:close", act, { once: true });
}

/** One way a component takes a place of the page away. */
export interface PlaceCase {
  /** The markup, with `inside` in the element whose id is `place`. */
  html: (inside: string) => string;
  /** Brings the place on screen, when the markup does not. */
  show?: () => unknown;
  /** Takes the place away. */
  leave: () => unknown;
}

/** One report of the dialog, with whether the place was still on screen when it was made. */
export interface Report {
  type: string;
  reason: unknown;
  shown: boolean;
}

/** Whether `element` or an ancestor is `hidden` or `inert`, or is off the page. */
export const gone = (element: Element): boolean =>
  !element.isConnected || element.closest("[hidden], [inert]") !== null;

/** Records what the inner dialog reports from now on. */
export function recordDialog(): Report[] {
  const reports: Report[] = [];
  const place = byId("place");
  for (const type of ["open", "close"]) {
    byId("opener").parentElement?.addEventListener(`stimeo--dialog:${type}`, (event) => {
      const { reason } = (event as CustomEvent<{ reason: unknown }>).detail;
      reports.push({ type, reason, shown: !gone(place) });
    });
  }
  return reports;
}

/** Asks the inner dialog to open from its button, the way a script on the page can. */
export function askToOpen(opener: HTMLElement = byId("opener")): void {
  opener.focus();
  opener.dispatchEvent(new CustomEvent("ask"));
}

/** Expects `modal` to be open and to hold the page. */
export function expectModal(modal: HTMLElement = byId("modal")): void {
  expect(modal.hidden).toBe(false);
  expect(byId("outside").closest("[inert]")).not.toBeNull();
  expect(document.body.style.overflow).toBe("hidden");
}

/** Expects no modal to hold the page. */
export function expectPageOperable(): void {
  expect(byId("outside").closest("[inert]")).toBeNull();
  expect(document.body.style.overflow).toBe("");
}

/** What a controller's source does to take content away: `hidden`, a covered exit, or a removal. */
const TAKES_AWAY = [
  /new AttributeLease(?:<[^>]+>)?\(\s*"hidden"/,
  /new SurfaceLease\(/,
  /new StateRegions\(/,
  /new Exit(?:Cover|Tail)\(/,
  /\.hidden = (?!false)/,
  /\(\w+, "hidden", /,
  /\.setAttribute\("hidden"/,
  /\.(?:remove\(\)|removeChild\(|replaceWith\(|replaceChildren\(|innerHTML = )/,
];

/** The names of the controllers in `directories` that take content of the page away. */
export const controllersTakingContentAway = (directories?: readonly string[]): string[] =>
  controllersMatching(TAKES_AWAY, directories);
