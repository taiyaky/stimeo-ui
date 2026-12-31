import { query } from "./dom";

/** The input or button that owns the popup. */
export const input = () => query<HTMLInputElement>('[role="combobox"]');
export const list = () => query('[role="listbox"]');
export const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
/** Types `text` over what the input holds. */
export const type = (text: string) => {
  input().focus();
  input().value = text;
  input().dispatchEvent(new InputEvent("input", { bubbles: true }));
};
export const named = (among: readonly HTMLElement[]) => among.map(({ textContent }) => textContent);
/**
 * What the popup shows: whether it is open, the options in sight, and the active one, as the
 * input names it and as the options carry `mark`.
 */
export const popup = (mark = '[aria-selected="true"]') => {
  const active = input().getAttribute("aria-activedescendant");
  return {
    expanded: input().getAttribute("aria-expanded"),
    shown: list().hidden ? null : named(options().filter((each) => !each.hidden)),
    active: [
      active && (document.getElementById(active)?.textContent ?? "nothing"),
      ...named(options().filter((each) => each.matches(mark))),
    ],
  };
};
/** {@link popup} of a closed one. */
export const closed = { expanded: "false", shown: null, active: [null] };

/** What the server renders of a list and of the input or button that owns it. */
export interface ListPage {
  readonly value?: string;
  /** The id of the input, `null` for one without any. */
  readonly id?: string | null;
  readonly options?: readonly string[];
  readonly expanded?: boolean;
  /** The ids of the options, by default the name of each. */
  readonly optionId?: (name: string, index: number) => string;
}
/** What every option of a page carries. */
export const optionAttributes = (
  { optionId = (name) => name }: ListPage,
  name: string,
  index: number,
) => {
  const id = optionId(name, index);
  return `${id ? `id="${id}"` : ""} role="option" data-value="${name}"`;
};
/** Ids that stay in their place while the options move. */
export const byPlace = (_: string, index: number) => `option-${index}`;
export const fruits = ["apple", "apricot", "banana"];
/** Pages whose input belongs to no component any more, though it is the same input. */
export const released: [string, (html: string) => string][] = [
  ["a page without the component", (html) => html.replace(/data-controller="[^"]*"/, "")],
  [
    "the input as none of the component's",
    (html) => html.replace(/data-[\w-]*-target="input"/, ""),
  ],
];
