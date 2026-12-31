/*
 * The controls that a component takes off the screen, or off the page, while they have focus, with
 * where the focus goes. Each case runs in happy-dom and in real browsers, so its steps read
 * nothing outside themselves.
 */

/** One way a component takes the control that has focus away. */
export interface HandedOnFocus {
  /** The page. */
  readonly html: string;
  /** Brings the control on screen where the page does not. */
  readonly show?: () => void;
  /** Finds the control; `#held` without it. */
  readonly held?: string;
  /** Takes the control away; pressing the control does without it. */
  readonly leave?: () => void;
  /** Finds what has focus then. */
  readonly next: string;
}

const at = (name: string, part: string) => `data-stimeo--${name}-target="${part}"`;
const button = (id: string, more = "") => `<button type="button" id="${id}" ${more}>${id}</button>`;

const optimistic = (hidden: string, shown: string) => `
  <form id="root" data-controller="stimeo--optimistic">${button("earlier")}
    <span ${at("optimistic", "hide")}>${button(hidden)}</span>
    <span ${at("optimistic", "hide")}>${button("share")}</span>
    <span ${at("optimistic", "show")} hidden>${button(shown)}</span></form>`;
const submit = () =>
  void document.getElementById("root")?.dispatchEvent(new CustomEvent("turbo:submit-start"));

const emptyState = (item: string) => `<div data-controller="stimeo--empty-state"
    data-stimeo--empty-state-item-selector-value=".item">
  <div ${at("empty-state", "empty")} hidden>${button("create")}</div>${button("between")}
  <ul id="list" ${at("empty-state", "list")}>${item}</ul></div>`;

const filter = (inside: string) => `<div data-controller="stimeo--filter"
    data-action="apply->stimeo--filter#apply">
  ${button("control", `aria-pressed="false" data-value="kept" ${at("filter", "control")}`)}
  ${inside}
  <p data-stimeo--filter-tokens="kept" ${at("filter", "item")}>${button("kept")}</p></div>`;
const filtered = (id: string) =>
  `<p data-stimeo--filter-tokens="other" ${at("filter", "item")}>${button(id)}</p>`;
const applyFilter = () => {
  const control = document.getElementById("control");
  control?.setAttribute("aria-pressed", "true");
  control?.parentElement?.dispatchEvent(new CustomEvent("apply"));
};

const nestedForm = (ids: string[], more = "") => `
  <div id="root" data-controller="stimeo--nested-form" ${more}>
    <div ${at("nested-form", "list")}>${ids
      .map((id) => `<fieldset>${button(id, at("nested-form", "remove"))}</fieldset>`)
      .join("")}</div>
    <template ${at("nested-form", "template")}><fieldset></fieldset></template>
    ${button("add", at("nested-form", "add"))}</div>`;

const dropzone = `<div data-controller="stimeo--file-dropzone">
  <div ${at("file-dropzone", "zone")}><input type="file" id="files" multiple aria-label="Files"
    ${at("file-dropzone", "input")} data-action="change->stimeo--file-dropzone#onChange"></div>
  <ul ${at("file-dropzone", "list")}></ul>
  <template ${at("file-dropzone", "itemTemplate")}><li ${at("file-dropzone", "item")}>
    <span ${at("file-dropzone", "name")}></span>
    <button type="button" aria-label="Remove {name}" ${at("file-dropzone", "remove")}></button>
  </li></template></div>`;
const chooseFiles = () => {
  const files = new DataTransfer();
  for (const name of ["a", "b", "c"]) files.items.add(new File(["x"], name));
  const input = document.getElementById("files") as HTMLInputElement;
  input.files = files.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

const chips = (name: string, ids: string[]) => `<div data-controller="stimeo--${name}">
  <ul ${at(name, "tags")}>${ids
    .map((id) => `<li data-value="${id}" ${at(name, "tag")}>${button(id, at(name, "remove"))}</li>`)
    .join("")}</ul>
  <input id="query" aria-label="Fruit" ${at(name, "input")}>
  <ul role="listbox" aria-label="Fruits" ${at(name, "list")} hidden>${ids
    .map(
      (id) => `<li role="option" aria-selected="true" data-value="${id}" ${at(name, "option")}
        data-action="click->stimeo--multi-select#toggleOption">`,
    )
    .join("")}</ul></div>`;

const frame = (inside: string) => `
  <div id="frame" data-controller="stimeo--frame-loading">${button("earlier")}${inside}
    <div ${at("frame-loading", "overlay")} hidden>${button("held")}</div></div>`;
const load = () =>
  void document
    .getElementById("frame")
    ?.dispatchEvent(new CustomEvent("turbo:before-fetch-request", { detail: {} }));
const giveUp = () =>
  void document
    .getElementById("frame")
    ?.dispatchEvent(new CustomEvent("turbo:fetch-request-error", { bubbles: true }));

const cleanUp = (inside: string) => `<div data-controller="stimeo--reset-on-restore"
    data-action="clean->stimeo--reset-on-restore#reset">
  ${button("earlier")}${inside}${button("later")}</div>`;

/** The cases, by the component and what it takes away. A page has a button before and after it. */
export const HANDED_ON_FOCUS: Readonly<Record<string, HandedOnFocus>> = {
  "accordion, the panel a button in it closes": {
    html: `<div data-controller="stimeo--accordion">
      <h3>${button("header", `aria-expanded="true" aria-controls="panel" ${at("accordion", "trigger")}`)}</h3>
      <div id="panel" ${at("accordion", "panel")}>
        ${button("held", 'data-action="stimeo--accordion#collapseAll"')}${button("later")}</div></div>`,
    next: "#header",
  },
  "carousel, the slide a button in it leaves": {
    html: `<section aria-label="Slides" data-controller="stimeo--carousel">
      ${button("previous", at("carousel", "prev"))}
      <div ${at("carousel", "slide")}>${button("held", 'data-action="stimeo--carousel#next"')}</div>
      <div ${at("carousel", "slide")}>${button("second")}</div>
      <div ${at("carousel", "slide")}>${button("third")}</div>
      ${button("following", at("carousel", "next"))}</section>`,
    next: "#following",
  },
  "carousel, the slide before the last": {
    html: `<section aria-label="Slides" data-controller="stimeo--carousel"
      data-stimeo--carousel-loop-value="false">
      ${button("previous", at("carousel", "prev"))}
      <div ${at("carousel", "slide")}>${button("held", 'data-action="stimeo--carousel#next"')}</div>
      <div ${at("carousel", "slide")}>${button("second")}</div>
      ${button("following", at("carousel", "next"))}</section>`,
    next: "#previous",
  },
  "carousel, the slide of a picker": {
    html: `<section aria-label="Slides" data-controller="stimeo--carousel">
      <div ${at("carousel", "slide")}>${button("held", 'data-action="stimeo--carousel#next"')}</div>
      <div ${at("carousel", "slide")}>${button("second")}</div>
      ${button("one", at("carousel", "picker"))}${button("two", at("carousel", "picker"))}</section>`,
    next: "#two",
  },
  "carousel, the slide after the first, without a button that leads on": {
    html: `<section aria-label="Slides" data-controller="stimeo--carousel"
      data-stimeo--carousel-loop-value="false">
      ${button("previous", at("carousel", "prev"))}
      <div ${at("carousel", "slide")}>${button("first")}</div>
      <div ${at("carousel", "slide")}>${button("held", 'data-action="stimeo--carousel#prev"')}</div>
      ${button("one", at("carousel", "picker"))}
      ${button("two", `${at("carousel", "picker")} data-action="stimeo--carousel#goto"`)}</section>`,
    show: () => document.getElementById("two")?.click(),
    next: "#one",
  },
  "empty-state, the list": {
    html: emptyState(`<li id="only" class="item"></li>${button("held")}`),
    leave: () => document.getElementById("only")?.remove(),
    next: "#create",
  },
  "empty-state, the empty state": {
    html: emptyState("").replace("create", "held"),
    leave: () => {
      const list = document.getElementById("list") as HTMLElement;
      list.innerHTML = '<li class="item"><button type="button" id="item">Item</button></li>';
    },
    next: "#item",
  },
  "filter, an item before another that goes too": {
    html: filter(`${filtered("held")}${filtered("other")}`),
    leave: applyFilter,
    next: "#kept",
  },
  "filter, a group left without items": {
    html: filter(`<div ${at("filter", "group")}>${button("held")}${filtered("other")}</div>`),
    leave: applyFilter,
    next: "#kept",
  },
  "nested-form, a row": {
    html: nestedForm(["first", "held", "third"]),
    next: "#third",
  },
  "nested-form, the last row": {
    html: nestedForm(["first", "second", "held"]),
    next: "#second",
  },
  "nested-form, the only row of a full list": {
    html: nestedForm(["held"], 'data-stimeo--nested-form-max-value="1"'),
    next: "#add",
  },
  "nested-form, the button that a list full from now on disables": {
    html: nestedForm(["first", "second"]),
    held: "#add",
    leave: () =>
      document.getElementById("root")?.setAttribute("data-stimeo--nested-form-max-value", "2"),
    next: "#second",
  },
  "file-dropzone, a file": {
    html: dropzone,
    show: chooseFiles,
    held: '[aria-label="Remove b"]',
    next: '[aria-label="Remove c"]',
  },
  "file-dropzone, the last file": {
    html: dropzone,
    show: chooseFiles,
    held: '[aria-label="Remove c"]',
    next: '[aria-label="Remove b"]',
  },
  "frame-loading, the overlay with a button that gives the load up": {
    html: frame(`<div ${at("frame-loading", "content")}>${button("content")}</div>`),
    show: load,
    leave: giveUp,
    next: "#content",
  },
  "frame-loading, the overlay without a content": {
    html: frame(""),
    show: load,
    leave: giveUp,
    next: "#after",
  },
  "reset-on-restore, a notice it hides": {
    html: cleanUp(`<div data-reset-hidden>${button("held")}</div>`),
    leave: () =>
      void document.getElementById("held")?.dispatchEvent(new Event("clean", { bubbles: true })),
    next: "#later",
  },
  "reset-on-restore, a notice a button in it removes": {
    html: cleanUp(
      `<div data-reset-remove>
        ${button("held", 'data-action="stimeo--reset-on-restore#reset"')}</div>`,
    ),
    next: "#later",
  },
  "optimistic, what a submission hides": {
    html: optimistic("held", "unlike"),
    leave: submit,
    next: "#unlike",
  },
  "optimistic, what a failure hides": {
    html: optimistic("like", "held"),
    show: submit,
    leave: () => {
      const detail = { success: false };
      document
        .getElementById("root")
        ?.dispatchEvent(new CustomEvent("turbo:submit-end", { detail }));
    },
    next: "#like",
  },
  "spinner, the indicator with a button that stops the load": {
    html: `<div data-controller="stimeo--spinner" data-action="load->stimeo--spinner#start" id="root">
      <div ${at("spinner", "indicator")} hidden>
        ${button("held", 'data-action="stimeo--spinner#stop"')}</div></div>`,
    show: () => void document.getElementById("root")?.dispatchEvent(new CustomEvent("load")),
    next: "#after",
  },
  ...Object.fromEntries(
    ["tags-input", "multi-select"].flatMap((name) => [
      [`${name}, a chip`, { html: chips(name, ["first", "held", "third"]), next: "#third" }],
      [
        `${name}, the last chip`,
        { html: chips(name, ["first", "second", "held"]), next: "#second" },
      ],
    ]),
  ),
};

/** The page of a case, with a control on either side of the component. */
export const pageOf = ({ html }: HandedOnFocus): string =>
  `${button("before")}${html}${button("after")}`;
