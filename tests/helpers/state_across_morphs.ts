import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { byId, query } from "./dom";
import { changedAttributes } from "./mutations";
import { countConnections, disconnectAndStopApplication } from "./stimulus";
import { tick } from "./timing";
import { morphElement } from "./turbo_morph";

/**
 * One state a component holds, through the Turbo morphs that reach it. The component's element
 * has the id `host`, and `HOST` stands for its `data-controller`, which one of the morphs leaves
 * out.
 */
export interface StateAcrossMorphs {
  readonly name: string;
  readonly identifier: string;
  readonly controller: ControllerConstructor & { readonly events?: readonly string[] };
  /** What the server renders, over and over, and what it renders once its own value changed. */
  readonly page: string;
  readonly changed: string;
  /** What the server renders once it changed only values that follow from the state. */
  readonly derived?: string;
  /** Has the browser say what it says after `act`, where the component reads its state there. */
  readonly browser?: () => void;
  /** Moves the component off what the server rendered, as the user does. */
  readonly act: () => void | Promise<void>;
  /** What the server would render of what is left without the component; `page` by default. */
  readonly left?: string;
  /** What the component shows, read from the document. */
  readonly shows: () => unknown;
  /** What `shows` reads after `act`, and after the morph into `changed`. */
  readonly acted: unknown;
  readonly followed: unknown;
  /** The names of the events that report the change of the server's, in order. */
  readonly reports?: readonly string[];
  /** The names of the events that report that the identifier went, in order. */
  readonly farewell?: readonly string[];
  /** Those that report that the controller stopped with its identifier there; `farewell` by default. */
  readonly stopped?: readonly string[];
  /** Proves that the component works on from what it shows after a kept state. */
  readonly goesOn?: () => void | Promise<void>;
  /** Where the component starts over when its element moves, what it shows then. */
  readonly moved?: unknown;
}

/** Every attribute inside `root`, element by element, whatever their order. */
const attributes = (root: Element) =>
  [...root.querySelectorAll("*")].map((element) =>
    Object.fromEntries(Array.from(element.attributes, ({ name, value }) => [name, value])),
  );

/** What every component that keeps its state across morphs promises, case by case. */
export function defineStateAcrossMorphs(cases: readonly StateAcrossMorphs[]): void {
  describe.each(cases)("$name across Turbo morphs", (fixture) => {
    const { identifier, controller, act, shows, acted, followed } = fixture;
    let application: Application;
    const events: string[] = [];

    /** The page as the server renders it, with the component in the first or second place, in a `box` of that `id` if given. */
    const render = (
      body: string,
      options: { second?: boolean; dropped?: boolean; box?: string } = {},
    ) => {
      const page = document.createElement("div");
      page.id = "page";
      const bare = body.replace("HOST", options.dropped ? "" : `data-controller="${identifier}"`);
      const html = options.box ? `<section id="${options.box}">${bare}</section>` : bare;
      const [first, second] = options.second ? ["", html] : [html, ""];
      page.innerHTML = `<div id="first">${first}</div><div id="second">${second}</div>`;
      return page;
    };
    const morph = async (...page: Parameters<typeof render>) => {
      morphElement(byId("page"), render(...page));
      await tick();
    };
    const report = (event: Event) => events.push(event.type.slice(identifier.length + 1));
    const start = async (options: Parameters<typeof render>[1] = {}) => {
      const root = document.createElement("main");
      root.append(render(fixture.page, options));
      document.body.replaceChildren(root);
      application = Application.start(root);
      application.register(identifier, controller);
      await tick();
      await act();
      await tick();
      expect(shows()).toEqual(acted);
      for (const name of controller.events ?? []) {
        document.addEventListener(`${identifier}:${name}`, report);
      }
    };

    afterEach(() => {
      for (const name of controller.events ?? []) {
        document.removeEventListener(`${identifier}:${name}`, report);
      }
      events.length = 0;
      disconnectAndStopApplication(application);
      document.body.innerHTML = "";
      vi.restoreAllMocks();
    });

    it("keeps its state while the server renders the same page", async () => {
      await start();
      const focused = document.activeElement;
      const host = byId("host");

      const changed = await changedAttributes(host, async () => {
        for (const _ of [1, 2]) await morph(fixture.page);
      });

      expect(shows()).toEqual(acted);
      expect(changed.filter((name) => name !== "style")).toEqual([]);
      expect(document.activeElement).toBe(focused);
      expect(events).toEqual([]);
      await fixture.goesOn?.();
    });

    it("takes over a state the server changed, and keeps to it", async () => {
      await start();

      await morph(fixture.changed);
      expect(shows()).toEqual(followed);
      expect(events).toEqual(fixture.reports ?? []);
      await morph(fixture.changed);

      expect(shows()).toEqual(followed);
      expect(events).toEqual(fixture.reports ?? []);
    });

    it.runIf(fixture.derived)(
      "shows what follows from its state though the server changed it",
      async () => {
        await start();

        for (const _ of [1, 2]) await morph(fixture.derived ?? "");

        expect(shows()).toEqual(acted);
        expect(events).toEqual([]);
        await fixture.goesOn?.();
      },
    );

    it("starts over in another item's container, though the ids in it are the same", async () => {
      const contain = (key: string) => {
        const page = render(fixture.page);
        const place = query("#first", page);
        const container = document.createElement("section");
        container.id = key;
        container.append(...place.childNodes);
        // An `id` around the component would bring it along into the other container.
        let around = query("#host", container).parentElement;
        for (; around && around !== container; around = around.parentElement) {
          around.removeAttribute("id");
        }
        place.append(container);
        return page;
      };
      const load = async (key: string, focused = "") => {
        const root = document.createElement("main");
        root.append(contain(key));
        document.body.replaceChildren(root);
        document.getElementById(focused)?.focus();
        application = Application.start(root);
        application.register(identifier, controller);
        await tick();
      };
      const read = () => [shows(), attributes(byId("page"))];
      fixture.browser?.();
      await load("item");
      await act();
      await tick();
      const [former, rendered] = [byId("host"), contain("next")];
      for (const host of [former, query("#host", rendered)]) host.removeAttribute("id");

      morphElement(byId("page"), rendered);
      await tick();

      const host = query(`#next [data-controller="${identifier}"]`);
      expect(host).not.toBe(former);
      host.id = "host";
      const started = read();

      // What has an `id` takes the focus along, so the page that just loaded has it in the same place.
      disconnectAndStopApplication(application);
      await load("next", document.activeElement?.id);
      expect(started).toEqual(read());
    });

    it("holds its state again after the server's change", async () => {
      await start();
      await morph(fixture.changed);
      await morph(fixture.page);
      await act();
      await tick();
      events.length = 0;

      await morph(fixture.page);

      expect(shows()).toEqual(acted);
      expect(events).toEqual([]);
    });

    it("answers for its state when the morph moves it", async () => {
      await start();
      const connections = countConnections(controller);

      await morph(fixture.page, { second: true });

      expect(byId("second").contains(byId("host"))).toBe(true);
      expect(connections()).not.toEqual([0, 0]);
      expect(shows()).toEqual("moved" in fixture ? fixture.moved : acted);
      expect(events).toEqual([]);
      await fixture.goesOn?.();
    });

    it.each([
      ["a new container", "", "next"],
      ["another container", "item", "next"],
      ["its container's place", "item", ""],
    ])("answers for its state when the morph moves it into %s", async (_, from, to) => {
      await start({ box: from });
      const host = byId("host");
      const connections = countConnections(controller);

      await morph(fixture.page, { box: to });

      expect(byId("host")).toBe(host);
      expect(connections()).not.toEqual([0, 0]);
      expect(shows()).toEqual("moved" in fixture ? fixture.moved : acted);
      expect(events).toEqual([]);
      await fixture.goesOn?.();
    });

    describe.each([
      ["is unloaded", () => application.unload(identifier)],
      ["is out of its application's reach", () => document.body.append(byId("page"))],
    ])("once it %s", (_, leave) => {
      it("leaves the page to the server's next morph", async () => {
        await start();
        leave();
        await tick();
        expect(events.splice(0)).toEqual(fixture.stopped ?? fixture.farewell ?? []);

        await morph(fixture.page);

        expect(byId("page").isEqualNode(render(fixture.page)), byId("page").outerHTML).toBe(true);
        expect(events).toEqual([]);
      });

      it("hands what it wrote to the next one on its element", async () => {
        await start();
        leave();
        await tick();
        query("main", document).append(byId("page"));
        application.register(identifier, controller);
        await tick();
        byId("host").removeAttribute("data-controller");
        await tick();

        expect(attributes(byId("page"))).toEqual(
          attributes(render(fixture.left ?? fixture.page, { dropped: true })),
        );
      });
    });

    it("leaves the page to the server once its identifier is gone", async () => {
      await start();
      const server = render(fixture.page, { dropped: true });

      await morph(fixture.page, { dropped: true });

      expect(byId("page").isEqualNode(server), byId("page").outerHTML).toBe(true);
      expect(events).toEqual(fixture.farewell ?? []);
    });
  });
}
