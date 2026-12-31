import type { ControllerConstructor } from "@hotwired/stimulus";
import { describe, expect, it } from "vitest";
import { events, listen, refresh, start } from "./component_morphs";
import { byId } from "./dom";
import { press as pressKey } from "./keyboard";
import { tick } from "./timing";

/** A component in a state of the user's, while it goes to another place on the page. */
export interface MovedComponent {
  readonly name: string;
  readonly controller: ControllerConstructor;
  /** The other controllers of the page, named without `stimeo--`. */
  readonly beside?: Record<string, ControllerConstructor>;
  readonly page: string;
  /** Brings the component into a state that the server knows nothing of. */
  readonly act: () => void | Promise<void>;
  /** What the user sees of that state. */
  readonly shows: () => unknown;
  /** Has the user go on from there; answers what that did. */
  readonly goesOn?: () => unknown;
  /** The page once the server has another value for what the component submits. */
  readonly served?: string;
  /** The events that a move is no reason for. */
  readonly events: readonly string[];
  /** Whether it stands the same on the page that Turbo carries it to. */
  readonly isCarried?: true;
}

export const click = (id: string) => {
  byId(id).dispatchEvent(new MouseEvent("click", { bubbles: true }));
};
export const texts = (selector: string) =>
  [...document.querySelectorAll(selector)].map((element) => element.textContent?.trim());

export const press = (id: string, key: string) => pressKey(byId(id), key);
export const type = (id: string, text: string) => {
  const input = byId(id) as HTMLInputElement;
  input.focus();
  input.value = text;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
};

export const FRUITS = ["Apple", "Apricot", "Banana"];
/** A list of `FRUITS`, one of them `selected`, that opens beside `opener`. */
export const fruits = (
  name: string,
  opener: string,
  selected = "",
) => `<div id="host" data-controller="stimeo--${name}">
  ${opener}<ul id="list" role="listbox" hidden data-stimeo--${name}-target="list">${FRUITS.map(
    (label) => `<li id="${label}" role="option" aria-selected="${label === selected}"
      data-value="${label}"
      data-stimeo--${name}-target="option">${label}</li>`,
  ).join("")}</ul><input id="field" type="hidden" name="fruit"
    data-stimeo--${name}-target="field">
    <ul id="tags" data-stimeo--${name}-target="tags"></ul>
    <div id="fields" data-stimeo--${name}-target="fields"></div>
    <template data-stimeo--${name}-target="tagTemplate"><li data-stimeo--${name}-target="tag"
      ><span data-stimeo--${name}-target="label"></span><button type="button"
      aria-label="Remove" data-stimeo--${name}-target="remove">x</button></li></template></div>`;
/** Whether the list is open, the options in sight, and the active one, as it is told and shown. */
export const list = () => [
  byId("open").getAttribute("aria-expanded"),
  byId("list").hidden,
  texts('[role="option"]:not([hidden])'),
  byId("open").getAttribute("aria-activedescendant"),
  texts('[role="option"][data-active]'),
];

/** A text input that filters `FRUITS`, with "ap" typed into it and "Apricot" active. */
export const picker = (
  name: string,
  event: string,
): Omit<MovedComponent, "controller" | "goesOn"> => ({
  name,
  page: fruits(
    name,
    `<input id="open" role="combobox" data-stimeo--${name}-target="input"
      data-action="input->stimeo--${name}#filter keydown->stimeo--${name}#onKeydown">`,
  ),
  act: () => {
    type("open", "ap");
    while (byId("open").getAttribute("aria-activedescendant") !== "Apricot") {
      press("open", "ArrowDown");
    }
  },
  shows: list,
  events: ["change", event, "reconcile"],
});
export const chooses = (shown: () => unknown) => () => {
  press("open", "Enter");
  return shown() === "Apricot";
};

/** Radios "s", "m" and "l", one of them checked. */
export const radios = (name: string, target: string, checked: string) =>
  ["s", "m", "l"]
    .map(
      (id) => `<span id="${id}" role="radio" aria-checked="${id === checked}" data-value="${id}"
        data-stimeo--${name}-target="${target}">${id}</span>`,
    )
    .join("");
export const tabStops = () =>
  [...document.querySelectorAll('[role="radio"][tabindex="0"]')].map(({ id }) => id);

/** Takes the component out and puts it back at once, as a script that moves it does. */
export const move = () => {
  const host = byId("host");
  const { parentElement: container } = host;
  host.remove();
  container?.append(host);
};
/** The page with the component in a container of this kind, or in none. */
const place = (html: string, container: string) =>
  `<p id="beside">Page</p>${container ? `<${container}>${html}</${container}>` : html}`;

/** A component on a page whose server changes a value of its, also as it moves the component. */
export interface ServedComponent {
  readonly name: string;
  /** Which of its values the server changes, where the component has more than one here. */
  readonly value?: string;
  readonly controller: ControllerConstructor;
  /** The component, whose element has the id `host`, before and after the server's change. */
  readonly page: string;
  readonly served: string;
  /** Changes the value as the user does. */
  readonly act?: () => void;
  /** The events that tell of the value and stay away as it connects; `change` and `reconcile` by default. */
  readonly events?: readonly string[];
}

/** Has each component report what the server changed once, whether it moves with that or stays. */
export const itReportsTheServersChange = (cases: readonly ServedComponent[]): void => {
  const named = cases.map((each) => ({
    ...each,
    title: `${each.name} ${each.value ?? ""}`.trim(),
  }));
  describe.each(named)("$title", (each) => {
    const { name, controller, page, served, act, events: heard = ["change", "reconcile"] } = each;
    const listenToIt = () => listen(...heard.map((event) => `stimeo--${name}:${event}`));
    const begin = async (isUsed = false) => {
      await start(place(page, "section"), { [name]: controller });
      if (isUsed) act?.();
      await tick();
      listenToIt();
      events.length = 0;
    };
    /** What the component reported, and the markup it stands with after that. */
    const change = async (html: string, container: string) => {
      const host = byId("host");
      await refresh(place(html, container));
      expect(byId("host")).toBe(host);
      return { reported: events.splice(0), html: host.outerHTML };
    };

    it("reports nothing as it connects", async () => {
      listenToIt();
      await start(place(served, "section"), { [name]: controller });
      expect(events).toEqual([]);
    });

    it.each([
      ["", false],
      [" after the user's", true],
    ])(
      "reports the server's change%s once, as it moves just as in its place",
      async (_, isUsed) => {
        await begin(isUsed);
        const inPlace = await change(served, "section");
        expect(inPlace.reported).toHaveLength(1);
        await begin(isUsed);
        expect(await change(served, "article")).toEqual(inPlace);
        expect(await change(served, "section")).toEqual({ ...inPlace, reported: [] });
      },
    );

    it("reports the user's value the server takes back, as it moves just as in its place", async () => {
      await begin(true);
      const inPlace = await change(page, "section");
      await begin(true);
      expect(await change(page, "article")).toEqual(inPlace);
    });

    it("reports each of two changes once, as each of them moves it", async () => {
      await begin();
      expect((await change(served, "article")).reported).toHaveLength(1);
      expect((await change(page, "section")).reported).toHaveLength(1);
      expect((await change(served, "article")).reported).toHaveLength(1);
    });

    /** Has the component as the server renders it now, written by a script. */
    const write = (host: HTMLElement) => {
      const page = document.createElement("div");
      page.innerHTML = served;
      const rendered = page.firstElementChild as HTMLElement;
      for (const { name, value } of rendered.attributes) host.setAttribute(name, value);
      if (host instanceof HTMLInputElement) host.value = host.defaultValue;
      host.replaceChildren(...rendered.childNodes);
    };

    it("reports nothing as the page's script moves it, whatever the script wrote meanwhile", async () => {
      await begin();
      move();
      await tick();
      expect(events).toEqual([]);
      const host = byId("host");
      const { parentElement: container } = host;
      host.remove();
      write(host);
      container?.append(host);
      await tick();
      expect(events).toEqual([]);
    });

    it("starts over as a script puts back what a morph took off the page", async () => {
      await begin();
      const host = byId("host");
      const { parentElement: container } = host;
      host.dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      host.remove();
      await tick();
      write(host);
      container?.append(host);
      await tick();
      expect(events).toEqual([]);
    });
  });
};

/** Has each component go on as it is put into another place, and start over on another page. */
export const itGoesOnAsItMoves = (cases: readonly MovedComponent[]): void => {
  describe.each(cases)("$name", (each) => {
    const {
      name,
      controller,
      beside,
      page,
      act,
      shows,
      goesOn,
      served,
      events: heard,
      isCarried,
    } = each;
    const begin = async (container: string) => {
      await start(place(page, container), { [name]: controller, ...beside });
      const unused = shows();
      await act();
      await tick();
      const used = shows();
      expect(used).not.toEqual(unused);
      listen(...heard.map((event) => `stimeo--${name}:${event}`));
      events.length = 0;
      return used;
    };
    /** Takes the component out and puts it back where it was, at once or a few microtasks later. */
    const reinsert = async (isNextPage = false) => {
      const host = byId("host");
      const { parentElement: container, nextSibling } = host;
      host.remove();
      if (isNextPage) await Promise.resolve();
      container?.insertBefore(host, nextSibling);
      await tick();
    };

    it.each([
      ["a new container", "", "section"],
      ["another container", "section", "article"],
      ["its container's place", "section", ""],
    ])("goes on as the server puts it into %s", async (_, from, to) => {
      const used = await begin(from);
      const host = byId("host");
      await refresh(place(page, to));
      expect(byId("host")).toBe(host);
      expect(host.closest("section, article, main")?.localName).toBe(to || "main");
      expect(shows()).toEqual(used);
      expect(events).toEqual([]);
      if (goesOn) expect(await goesOn()).toBe(true);
    });

    it("goes on as the page's script takes it out and puts it back", async () => {
      const used = await begin("section");
      await reinsert();
      expect(shows()).toEqual(used);
      expect(events).toEqual([]);
      if (goesOn) expect(await goesOn()).toBe(true);
    });

    if (served) {
      it("takes in what the server changed as it moved, just as in its place", async () => {
        const change = async (to: string) => {
          await begin("section");
          await refresh(place(served, to));
          return [shows(), ...events.splice(0)];
        };
        const [, ...reported] = await change("section");
        expect(reported).not.toEqual([]);
        expect(await change("article")).toEqual([shows(), ...reported]);
      });
    }

    it(`${isCarried ? "goes on" : "starts over"} on the page that Turbo carries it to`, async () => {
      const used = await begin("section");
      byId("host").setAttribute("data-turbo-permanent", "");
      await reinsert(true);
      if (isCarried) expect(shows()).toEqual(used);
      else expect(shows()).not.toEqual(used);
    });
  });
};
