import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, vi } from "vitest";
import { byId, query } from "./dom";
import { disconnectAndStopApplication } from "./stimulus";
import { tick } from "./timing";
import { morphElement } from "./turbo_morph";

let application: Application | undefined;
const heard: string[] = [];

/** The events {@link listen} heard, each as its bare name and its detail. */
export const events: string[] = [];
const report = (event: Event) => {
  const { detail } = event as CustomEvent<unknown>;
  events.push(`${event.type.split(":").at(-1)} ${JSON.stringify(detail ?? null)}`);
};
/** Records from now on the events of `types`. */
export const listen = (...types: string[]): void => {
  for (const type of types) {
    document.addEventListener(type, report);
    heard.push(type);
  }
};

/** Takes the page and its listeners away after each test of the file that calls it. */
export const cleanUpMorphPage = (): void => {
  afterEach(() => {
    for (const type of heard.splice(0)) document.removeEventListener(type, report);
    events.length = 0;
    if (application) disconnectAndStopApplication(application);
    application = undefined;
    document.body.replaceChildren();
  });
};

/** A page as the server renders it, with `html` inside. */
const render = (html: string) => {
  const page = document.createElement("main");
  page.id = "page";
  page.innerHTML = html;
  return page;
};
/**
 * Shows a page with `html` and connects the controllers, named without `stimeo--`, for it alone.
 * The user is on the element with the `id` `focused` by then, where one is given.
 */
export const start = async (
  html: string,
  controllers: Record<string, ControllerConstructor>,
  focused = "",
): Promise<void> => {
  if (application) disconnectAndStopApplication(application);
  document.body.replaceChildren(render(html));
  document.getElementById(focused)?.focus();
  application = Application.start();
  for (const [name, controller] of Object.entries(controllers)) {
    application.register(`stimeo--${name}`, controller);
  }
  await tick();
};

/** The controller connected to `element` under `name`, without `stimeo--`. */
export const connected = <T>(element: Element, name: string): T =>
  application?.getControllerForElementAndIdentifier(element, `stimeo--${name}`) as T;

/** Morphs the page into `html`, as a refresh does. */
export const refresh = async (html: string): Promise<void> => {
  morphElement(byId("page"), render(html));
  await tick();
};
/** Morphs each existing child of the component with its rendered counterpart. */
export const refreshChildren = async (html: string): Promise<void> => {
  const host = query("[data-controller]");
  const rendered = query("[data-controller]", render(html));
  for (const [index, child] of [...host.children].entries()) {
    const next = rendered.children[index];
    if (next) morphElement(child, next);
  }
  await tick();
};
/** Both ways a morph reaches a component, for a table of tests. */
export const morphs = [
  ["the page", refresh],
  ["the content of the component", refreshChildren],
] as const;
/** How many times `act` has the page searched for the targets `name` of a component. */
export const searches = async (name: string, act: () => Promise<void>): Promise<number> => {
  const search = vi.spyOn(Element.prototype, "querySelectorAll");
  await act();
  const { length } = search.mock.calls.filter(([selector]) => selector.includes(`~="${name}"`));
  search.mockRestore();
  return length;
};
/** Takes the target attribute of `element` away while `act` runs, within one task. */
export const whileUnmarked = async (
  element: Element,
  name: string,
  act: () => void,
): Promise<void> => {
  const attribute = `data-stimeo--${name}-target`;
  const target = element.getAttribute(attribute) as string;
  element.removeAttribute(attribute);
  act();
  element.setAttribute(attribute, target);
  await tick();
};

const unmark = (element: Element, name: string) => {
  element.removeAttribute(`data-stimeo--${name}-target`);
};
/** Takes the target attribute of `element` away for good while the component is off the page. */
export const unmarkWhileAway = async (element: Element, name: string): Promise<void> => {
  const host = query("[data-controller]");
  const place = document.createComment("");
  host.replaceWith(place);
  await tick();
  unmark(element, name);
  place.replaceWith(host);
  await tick();
};
/** Both ways an element stops being a target while it stays in the component. */
export const departures = [
  [
    "on the page",
    async (element: Element, name: string): Promise<void> => {
      unmark(element, name);
      await tick();
    },
  ],
  ["off the page", unmarkWhileAway],
] as const;
