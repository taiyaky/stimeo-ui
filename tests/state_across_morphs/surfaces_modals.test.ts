import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertDialogController } from "../../src/controllers/alert_dialog_controller";
import { CommandPaletteController } from "../../src/controllers/command_palette_controller";
import { DialogController } from "../../src/controllers/dialog_controller";
import { DrawerController } from "../../src/controllers/drawer_controller";
import { SidebarController } from "../../src/controllers/sidebar_controller";
import { byId, query } from "../helpers/dom";
import { keyEvent, typeKey } from "../helpers/keyboard";
import { recordListeners } from "../helpers/listeners";
import { countConnections, disconnectAndStopApplication } from "../helpers/stimulus";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/** What a server renders of a modal: the state, the identity and the contents of its surface. */
interface Rendered {
  /** Whether the server renders the surface shown; left out for a closed one. */
  readonly shown?: boolean;
  readonly key?: string;
  readonly content?: string;
}

interface Modal {
  readonly name: string;
  readonly identifier: string;
  readonly controller: ControllerConstructor & { readonly events?: readonly string[] };
  readonly render: (rendered: Rendered) => string;
  /** Whether a surface the server renders shown opens on a page load. */
  readonly opensAsRendered: boolean;
}

const CONTENT = `<h2>Delete A?</h2>
  <button type="button" class="first">First</button>
  <button type="button" class="second">Second</button>`;
const KEY = 'id="surface"';
const trigger = (identifier: string) =>
  `<button id="trigger" type="button" data-${identifier}-target="trigger"
           data-action="${identifier}#open">Open</button>`;
const plain =
  (identifier: string, role: string) =>
  ({ shown = false, key = KEY, content = CONTENT }: Rendered) =>
    `
    ${trigger(identifier)}
    <div ${key} class="surface" role="${role}" aria-modal="true" aria-label="A"
         ${shown ? "" : "hidden"} data-${identifier}-target="dialog">${content}</div>`;

const MODALS: readonly Modal[] = [
  {
    name: "dialog",
    identifier: "stimeo--dialog",
    controller: DialogController,
    render: plain("stimeo--dialog", "dialog"),
    opensAsRendered: false,
  },
  {
    name: "alert-dialog",
    identifier: "stimeo--alert-dialog",
    controller: AlertDialogController,
    render: plain("stimeo--alert-dialog", "alertdialog"),
    opensAsRendered: false,
  },
  {
    name: "drawer",
    identifier: "stimeo--drawer",
    controller: DrawerController,
    render: ({ shown = false, key = KEY, content = CONTENT }) => `
      ${trigger("stimeo--drawer")}
      <div ${shown ? "" : "hidden"} data-stimeo--drawer-target="overlay">
        <div ${key} class="surface" role="dialog" aria-modal="true" aria-label="A"
             data-state="${shown ? "open" : "closed"}" ${shown ? "" : "hidden"}
             data-stimeo--drawer-target="panel">${content}</div></div>`,
    opensAsRendered: true,
  },
  {
    name: "sidebar overlay",
    identifier: "stimeo--sidebar",
    controller: SidebarController,
    render: ({ shown = false, key = KEY, content = CONTENT }) => `
      ${trigger("stimeo--sidebar")}
      <div data-stimeo--sidebar-target="backdrop" hidden></div>
      <aside ${key} class="surface" aria-label="A" data-mode="inline" data-state="expanded"
             ${shown ? "" : "hidden"} data-stimeo--sidebar-target="panel">${content}</aside>`,
    opensAsRendered: false,
  },
  {
    name: "command-palette",
    identifier: "stimeo--command-palette",
    controller: CommandPaletteController,
    render: ({ shown = false, key = KEY, content = CONTENT }) => `
      ${trigger("stimeo--command-palette")}
      <div ${key} class="surface" role="dialog" aria-modal="true" aria-label="A"
           ${shown ? "" : "hidden"} data-stimeo--command-palette-target="dialog">
        <input role="combobox" aria-label="Search" aria-controls="list" aria-expanded="false"
               data-stimeo--command-palette-target="input"
               data-action="input->stimeo--command-palette#filter">
        <ul id="list" role="listbox" data-stimeo--command-palette-target="list">
          <li id="new" role="option" data-stimeo--command-palette-target="option">New</li>
          <li id="old" role="option" data-stimeo--command-palette-target="option">Old</li>
        </ul>${content}</div>`,
    opensAsRendered: true,
  },
];

const surface = () => query(".surface");
const isShown = () => !surface().hidden;
/** Presses Escape where focus is, and says whether a layer consumed the press. */
const pressEscape = () => {
  const event = keyEvent("Escape");
  typeKey(document.activeElement ?? document, event);
  return event.defaultPrevented;
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe.each(MODALS)("an open $name whose server renders it again", (modal) => {
  const { identifier, controller, opensAsRendered } = modal;
  let application: Application;
  const events: string[] = [];
  /** Collects the events of the component, not the ones of a dialog inside it. */
  const report = (event: Event) => {
    const { parentElement: place } = event.target as Element;
    if (place?.matches("#page > div")) events.push(event.type.slice(identifier.length + 1));
  };

  /** The page, with the component in the place of that id. */
  const page = (
    rendered: Rendered = {},
    options: { place?: string; dropped?: boolean; attributes?: string } = {},
  ) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = `
      <button id="outside" type="button">Outside</button>
      <div id="here"></div><div id="there"></div><div id="away" hidden></div>`;
    const name = options.dropped ? "" : `data-controller="${identifier}"`;
    query(`#${options.place ?? "here"}`, root).innerHTML =
      `<div id="host" ${name} ${options.attributes ?? ""}>${modal.render(rendered)}</div>`;
    return root;
  };
  const start = async (rendered: Rendered = {}) => {
    const root = document.createElement("div");
    root.append(page(rendered));
    document.body.replaceChildren(root);
    application = Application.start(root);
    application.register(identifier, controller);
    await tick();
    for (const name of controller.events ?? []) {
      document.addEventListener(`${identifier}:${name}`, report);
    }
  };
  const open = async () => {
    byId("trigger").focus();
    byId("trigger").click();
    await tick();
    expect(isShown()).toBe(true);
    events.length = 0;
  };
  const morph = async (...rendering: Parameters<typeof page>) => {
    morphElement(byId("page"), page(...rendering));
    await tick();
  };
  /** Expects the surface to be the page's one modal, with focus on `focused`. */
  const expectOpen = (focused: Element | null) => {
    expect(isShown()).toBe(true);
    expect(byId("outside").closest("[inert]") !== null).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
    expect(document.activeElement).toBe(focused);
    expect(events).toEqual([]);
    expect(pressEscape()).toBe(true);
    expect(byId("outside").closest("[inert]")).toBeNull();
    expect(pressEscape()).toBe(false);
  };
  /** Expects no modal left on the page, and focus on the trigger. */
  const expectClosed = (focused: Element | null = byId("trigger")) => {
    expect(isShown()).toBe(false);
    expect(document.querySelectorAll("[inert]")).toHaveLength(0);
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(focused);
    expect(events).toEqual([]);
    expect(pressEscape()).toBe(false);
  };

  afterEach(() => {
    for (const name of controller.events ?? []) {
      document.removeEventListener(`${identifier}:${name}`, report);
    }
    events.length = 0;
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it.each([
    ["with an id, whatever it says", KEY, CONTENT.replace("Delete A?", "Delete it?")],
    ["with a data-value, whatever it says", 'data-value="7"', "<button>Other</button>"],
    ["without either, saying the same", "", CONTENT],
  ])("stays open %s", async (_, key, content) => {
    await start({ key });
    await open();
    const button = query(".surface button");
    button.focus();

    for (const _ of [1, 2]) await morph({ key, content });

    expectOpen(content.includes("Other") ? query(".surface button") : button);
  });

  it.each([
    ["with another id", KEY, 'id="other"', CONTENT],
    ["with another data-value", 'data-value="7"', 'data-value="8"', CONTENT],
    ["with an id it had not", "", KEY, CONTENT],
    ["without either, saying something else", "", "", CONTENT.replace("Delete A?", "Delete B?")],
  ])("closes %s", async (_, before, after, content) => {
    await start({ key: before });
    await open();

    await morph({ key: after, content });

    expectClosed();
    await open();
    expect(pressEscape()).toBe(true);
  });

  it.each([
    ["with an id, whatever it says", KEY, "Delete B?", true],
    ["without one, saying the same", "", "Delete A?", true],
    ["without one, saying something else", "", "Delete B?", false],
  ])("goes by the item where another wrapper holds it: %s", async (_, key, title, isKept) => {
    // An id inside takes the wrapper off the page without an event of its own.
    const field = '<input id="name" aria-label="Name">';
    const wrapped = (wrapper: string, content: string) => {
      const root = page({ key, content: content + field });
      const place = document.createElement("section");
      place.id = wrapper;
      const inside = query(".surface", root);
      inside.replaceWith(place);
      place.append(inside);
      return root;
    };
    await start({ key });
    byId("page").replaceWith(wrapped("one", CONTENT));
    await tick();
    await open();

    for (const _again of [1, 2]) {
      morphElement(byId("page"), wrapped("two", CONTENT.replace("Delete A?", title)));
      await tick();
      expect(document.getElementById("one")).toBeNull();
    }

    if (isKept) expectOpen(document.activeElement);
    else expectClosed(document.activeElement);
    expect(isShown()).toBe(false);
  });

  it("closes in place where the row it is in becomes the next one's", async () => {
    await start({ key: "" });
    await open();
    const { firstElementChild: host } = byId("here");

    await morph({ key: "", content: CONTENT.replace("Delete A?", "Delete B?") });

    expect(byId("here").firstElementChild).toBe(host);
    expectClosed();
  });

  /** What a surface titled `title` holds where another modal opens inside it. */
  const holding = (title: string) => `<h2>${title}</h2>
    <div data-controller="stimeo--dialog">
      <button id="ask" type="button" data-action="stimeo--dialog#open"
              data-stimeo--dialog-target="trigger">Ask</button>
      <div id="inner" role="dialog" aria-label="Inner" hidden
           data-stimeo--dialog-target="dialog"><button type="button">Yes</button></div></div>`;
  const openBoth = async () => {
    await start({ key: "", content: holding("A") });
    if (identifier !== "stimeo--dialog") application.register("stimeo--dialog", DialogController);
    await open();
    byId("ask").click();
    expect(byId("inner").hidden).toBe(false);
  };

  it.runIf(!identifier.includes("palette"))(
    "writes nothing more once a listener of the modal closed inside it turned it off",
    async () => {
      await openBoth();
      const read = () => [...surface().attributes].map(({ name, value }) => `${name}=${value}`);
      let left: string[] = [];
      const instance = application.getControllerForElementAndIdentifier(byId("host"), identifier);
      const turnOff = () => {
        instance?.disconnect();
        left = read();
      };
      document.addEventListener("stimeo--dialog:close", turnOff, { once: true });

      await morph({ key: "", content: holding("B") });

      expect(left).not.toEqual([]);
      expect(read()).toEqual(left);
      expect(document.querySelectorAll("[inert]")).toHaveLength(0);
      expect(document.body.style.overflow).toBe("");
    },
  );

  it("closes the modal open inside it ahead of it", async () => {
    await openBoth();
    const shownThen: boolean[] = [];
    byId("inner").parentElement?.addEventListener("stimeo--dialog:close", () => {
      shownThen.push(isShown());
    });
    await morph({ key: "", content: holding("A") });
    expect([isShown(), byId("inner").hidden]).toEqual([true, false]);

    await morph({ key: "", content: holding("B") });

    expect(byId("inner").hidden).toBe(true);
    expect(shownThen).toEqual([true]);
    expectClosed();
  });

  it("closes where the server renders it no more", async () => {
    await start();
    await open();
    const rendered = page();
    query(".surface", rendered).remove();

    morphElement(byId("page"), rendered);
    await tick();

    expect(document.querySelectorAll("[inert]")).toHaveLength(0);
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(byId("trigger"));
    expect(events).toEqual([]);
    expect(pressEscape()).toBe(false);
  });

  describe("whose surface the server renders no more", () => {
    const BESIDE =
      ':is([data-stimeo--drawer-target="overlay"], [data-stimeo--sidebar-target="backdrop"])';
    /** The page without the surface, or without it and what the component shows beside it. */
    const without = (rendered: Rendered, isAlone: boolean) => {
      const root = page(rendered);
      const beside = query("#host", root).querySelector(BESIDE);
      if (beside && isAlone) beside.after(query(".surface", root));
      query(".surface", root).remove();
      if (!isAlone) beside?.remove();
      return root;
    };
    const cases = [false, true]
      .filter((shown) => opensAsRendered || !shown)
      .flatMap((shown) =>
        [true, false].flatMap((isAlone) =>
          ["", KEY].map(
            (key) => [shown ? "open" : "closed", isAlone ? "alone" : "whole", key] as const,
          ),
        ),
      );

    it.each(cases)("is closed, rendered %s before, once it goes %s (%s)", async (is, goes, key) => {
      const rendered = { shown: is === "open", key };
      await start(rendered);
      for (const state of ["left open", "closed by the user"]) {
        if (surface().hidden) await open();
        if (state === "closed by the user") expect(pressEscape()).toBe(true);
        events.length = 0;

        for (const _ of [1, 2]) {
          morphElement(byId("page"), without(rendered, goes === "alone"));
          await tick();
          expect(document.querySelector(".surface")).toBeNull();
          expect(document.querySelectorAll("[inert]")).toHaveLength(0);
          expect(document.body.style.overflow).toBe("");
          expect(query("#host").querySelector(`${BESIDE}:not([hidden])`)).toBeNull();
          expect(byId("host").getAttribute(`data-${identifier}-open-value`)).not.toBe("true");
          expect(events).toEqual([]);
        }
        expect(pressEscape()).toBe(false);

        // Back again, the same item is as it was left.
        await morph(rendered);
        expect(isShown()).toBe(false);
      }
    });

    it("is closed as a morph of the part it is in renders none", async () => {
      const wrapped = () => {
        const root = page();
        const part = document.createElement("section");
        part.id = "part";
        const inside = query(".surface", root);
        inside.replaceWith(part);
        part.append(inside);
        return root;
      };
      await start();
      byId("page").replaceWith(wrapped());
      await tick();
      await open();
      expect(document.body.style.overflow).toBe("hidden");

      const bare = query("#part", wrapped());
      bare.replaceChildren();
      morphElement(byId("part"), bare);
      await tick();

      expect(document.body.style.overflow).toBe("");
      expect(document.querySelectorAll("[inert]")).toHaveLength(0);
      expect(events).toEqual([]);
      expect(pressEscape()).toBe(false);
    });

    it("is closed as the server renders none, where the page took it away open", async () => {
      const isLocked = () => document.body.style.overflow === "hidden";
      await start();
      await open();
      surface().remove();
      await tick();
      expect(isLocked()).toBe(true);
      // One that renders something else in the component says nothing about the surface.
      morphElement(byId("trigger"), query("#trigger", page()));
      await tick();
      expect(isLocked()).toBe(true);

      for (const _ of [1, 2]) {
        morphElement(byId("page"), without({}, false));
        await tick();
        expect(isLocked()).toBe(false);
        expect(document.querySelectorAll("[inert]")).toHaveLength(0);
        expect(events).toEqual([]);
      }
      await morph();

      expect(isShown()).toBe(false);
      expect(pressEscape()).toBe(false);
    });

    it("stays open while only what is beside it goes", async () => {
      const rendered = page();
      const beside = query("#host", rendered).querySelector(BESIDE);
      if (!beside) return;
      await start();
      beside.after(query(".surface", rendered));
      morphElement(byId("page"), rendered);
      await tick();
      await open();
      query(".second").focus();
      const bare = page();
      query("#host", bare).append(query(".surface", bare));
      query(BESIDE, bare).remove();

      morphElement(byId("page"), bare);
      await tick();

      expectOpen(query(".second"));
    });
  });

  it("goes on where the same morph moves it", async () => {
    await start();
    await open();
    const connections = countConnections(controller);
    query(".second").focus();

    await morph({}, { place: "there" });

    expect(byId("there").contains(surface())).toBe(true);
    expect(connections()).toEqual([1, 1]);
    expect(surface().contains(document.activeElement)).toBe(true);
    expectOpen(document.activeElement);
  });

  it("follows the server in the morph that moves it", async () => {
    await start({ shown: !opensAsRendered });
    if (!opensAsRendered) await open();

    await morph({ shown: opensAsRendered }, { place: "there" });

    expect(byId("there").contains(surface())).toBe(true);
    expect(isShown()).toBe(opensAsRendered);
    expect(document.body.style.overflow).toBe(opensAsRendered ? "hidden" : "");
    expect(events).toEqual([]);
  });

  it("closes where the same morph moves it and makes another item of it", async () => {
    await start({ key: "" });
    await open();

    await morph(
      { key: "", content: CONTENT.replace("Delete A?", "Delete B?") },
      { place: "there" },
    );

    expectClosed();
  });

  it("closes where a morph moves it into content that is away", async () => {
    await start();
    await open();

    await morph({}, { place: "away" });

    expect(isShown()).toBe(false);
    expect(document.querySelectorAll("[inert]")).toHaveLength(0);
    expect(document.body.style.overflow).toBe("");
    expect(events).toEqual([]);
    expect(pressEscape()).toBe(false);
  });

  it.each([
    ["the server drops its identifier", () => morph({}, { dropped: true })],
    ["it leaves the page", () => byId("host").remove()],
    ["its application unloads it", () => application.unload(identifier)],
    ["it moves out of its application's reach", () => document.body.append(byId("page"))],
  ])("holds nothing once %s", async (_, leave) => {
    const ledger = recordListeners();
    await start();
    await open();
    const host = byId("host");
    expect(ledger.live(host, "turbo:before-morph-element")).not.toEqual([]);

    await leave();
    await tick();

    expect(ledger.live(host, "turbo:before-morph-element")).toEqual([]);
    expect(document.querySelectorAll("[inert]")).toHaveLength(0);
    expect(document.body.style.overflow).toBe("");
    expect(events).toEqual([]);
    expect(pressEscape()).toBe(false);
  });

  it("opens on the item a morph has just brought", async () => {
    await start({ key: "" });
    await open();
    const content = CONTENT.replace("Delete A?", "Delete B?");

    morphElement(byId("page"), page({ key: "", content }));
    byId("trigger").click();
    await tick();

    expect(isShown()).toBe(true);
    expect(surface().textContent).toContain("Delete B?");
    expect(surface().contains(document.activeElement)).toBe(true);
    expect(events).toEqual(controller.events?.includes("open") ? ["open"] : []);
  });

  it("opens where the user opens it in the task of a morph that closes it", async () => {
    await start({ shown: true });
    if (!isShown()) await open();

    morphElement(byId("page"), page());
    byId("trigger").click();
    await tick();

    expect(isShown()).toBe(true);
    expect(surface().contains(document.activeElement)).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
  });

  it.runIf(!identifier.match(/drawer|sidebar|palette/))(
    "reads what a morph renders only while it is open",
    async () => {
      const ledger = recordListeners();
      await start();
      const read = () => ledger.live(byId("host"), "turbo:before-morph-element").length;
      expect(read()).toBe(0);
      await open();
      expect(read()).toBe(1);

      expect(pressEscape()).toBe(true);

      expect(read()).toBe(0);
    },
  );

  it.runIf(identifier === "stimeo--dialog")(
    "reads nothing where a listener of its opening hides it",
    async () => {
      const ledger = recordListeners();
      await start();
      const hide = () => {
        surface().hidden = true;
      };
      document.addEventListener(`${identifier}:open`, hide, { once: true });

      byId("trigger").click();

      expect(isShown()).toBe(false);
      expect(document.querySelectorAll("[inert]")).toHaveLength(0);
      expect(ledger.live(byId("host"), "turbo:before-morph-element")).toEqual([]);
    },
  );

  it("stays closed while the server renders it closed", async () => {
    await start();
    byId("trigger").focus();

    for (const key of [KEY, "", 'id="other"']) await morph({ key });

    expectClosed();
  });

  describe("into another element", () => {
    /** The surface as a stream or a frame brings it, without a morph. */
    const rendering = (rendered: Rendered) => query(".surface", page(rendered));
    const replace = (rendered: Rendered) => surface().replaceWith(rendering(rendered));
    const FAULTY = `<p role="alert">Name is missing</p>${CONTENT}`;
    const OTHER = CONTENT.replace("Delete A?", "Delete B?");

    it.each([
      ["with the same id, which says what is wrong", KEY, FAULTY],
      ["with the same data-value, which says what is wrong", 'data-value="7"', FAULTY],
      ["without either, which says the same", "", CONTENT],
    ])("stays open for one %s", async (_, key, content) => {
      await start({ key });
      await open();
      query(".second").focus();

      for (const _ of [1, 2]) {
        replace({ key, content });
        await tick();
      }

      expect(surface().contains(document.activeElement)).toBe(true);
      expectOpen(document.activeElement);
      expect(document.activeElement).toBe(byId("trigger"));
    });

    it.each([
      ["with another id", KEY, 'id="other"', CONTENT],
      ["with another data-value", 'data-value="7"', 'data-value="8"', CONTENT],
      ["with an id the earlier one had not", "", KEY, CONTENT],
      ["without either, which says something else", "", "", OTHER],
    ])("closes for one %s", async (_, before, after, content) => {
      await start({ key: before });
      await open();

      replace({ key: after, content });
      await tick();

      expectClosed();
      await open();
      replace({ key: after, content });
      await tick();
      expect(isShown()).toBe(after !== "" || content === OTHER);
      expect(pressEscape()).toBe(true);
    });

    it.each([
      ["the same item", KEY, true],
      ["another item", 'id="other"', false],
    ])("compares one that comes later with the one that left: %s", async (_, key, isKept) => {
      await start();
      await open();
      const holder = surface().parentElement;

      surface().remove();
      await tick();
      holder?.append(rendering({ key, content: FAULTY }));
      await tick();

      expect(isShown()).toBe(isKept);
      if (isKept) expect(surface().contains(document.activeElement)).toBe(true);
      else expectClosed();
    });

    it("closes for another item put ahead of it", async () => {
      await start();
      await open();
      const former = surface();

      former.before(rendering({ key: 'id="other"' }));
      await tick();

      expect(former.hidden).toBe(true);
      expectClosed();
    });

    it("opens on another item put ahead of it in that task", async () => {
      await start();
      await open();
      const former = surface();

      former.before(rendering({ key: 'id="other"' }));
      byId("trigger").click();
      await tick();

      expect([surface().hidden, former.hidden]).toEqual([false, true]);
      expect(surface().contains(document.activeElement)).toBe(true);
      expect(events).toEqual(controller.events?.includes("open") ? ["open"] : []);
    });

    it.runIf(opensAsRendered)("knows what the server declares of the same item", async () => {
      await start();
      await open();

      replace({ shown: true });
      await tick();
      expect(pressEscape()).toBe(true);
      events.length = 0;
      await morph({ shown: true });

      expectClosed();
    });

    it("starts closed for another item, however the server renders it", async () => {
      await start({ shown: true });
      if (!isShown()) await open();
      events.length = 0;

      replace({ shown: true, key: 'id="other"' });
      await tick();

      expect(isShown()).toBe(false);
      expect(document.querySelectorAll("[inert]")).toHaveLength(0);
      expect(document.body.style.overflow).toBe("");
      expect(events).toEqual([]);
      expect(pressEscape()).toBe(false);
    });

    it("stays closed for any item while it is closed", async () => {
      await start();
      byId("trigger").focus();

      for (const key of [KEY, 'id="other"', ""]) {
        replace({ key, content: OTHER });
        await tick();
      }

      expectClosed();
    });

    it("is open on the item that has just come where the user opens that one", async () => {
      await start();
      await open();

      replace({ key: 'id="other"', content: OTHER });
      byId("trigger").click();
      await tick();

      expect(isShown()).toBe(true);
      expect(surface().textContent).toContain("Delete B?");
      expect(surface().contains(document.activeElement)).toBe(true);
      expect(events).not.toContain("close");
    });

    it("belongs to the item it was opened on, not to one that was there closed", async () => {
      await start();
      replace({ key: 'id="other"' });
      await tick();
      await open();

      replace({ key: 'id="other"', content: FAULTY });
      await tick();

      expect(isShown()).toBe(true);
      expect(surface().contains(document.activeElement)).toBe(true);
    });
  });

  it.runIf(!opensAsRendered)("starts closed however the server renders it", async () => {
    await start({ shown: true });
    byId("outside").focus();
    expectClosed(byId("outside"));

    for (const key of [KEY, "", 'id="other"']) await morph({ shown: true, key });

    expectClosed(byId("outside"));
  });

  it.runIf(!opensAsRendered).each([
    ["with", KEY],
    ["without", ""],
  ])("closes where the server hides what it showed, %s an id", async (_, key) => {
    await start({ shown: true, key });
    await open();
    await morph({ shown: true, key });
    expect(isShown()).toBe(true);

    await morph({ key });
    expectClosed();
    // What it renders again from then on is no news.
    await open();
    await morph({ key });

    expect(isShown()).toBe(true);
  });

  it.runIf(!opensAsRendered)(
    "counts from what a surface put in its place was rendered",
    async () => {
      await start({ shown: true });
      await open();
      const next = query(".surface", page());
      surface().replaceWith(next);
      await tick();
      expect(isShown()).toBe(true);

      await morph();
      expect(isShown()).toBe(true);
      await morph({ shown: true });
      await morph();

      expectClosed();
    },
  );

  it.runIf(opensAsRendered)("follows the server where it opens and closes it", async () => {
    const shows = () => [
      byId("host").getAttribute(`data-${identifier}-open-value`),
      surface().getAttribute("data-placement"),
    ];
    await start();
    byId("trigger").focus();
    const placement = surface().getAttribute("data-placement");
    expect(placement !== null).toBe(identifier === "stimeo--drawer");

    await morph({ shown: true });
    expect(isShown()).toBe(true);
    expect(surface().contains(document.activeElement)).toBe(true);
    expect(shows()).toEqual(["true", placement]);
    await morph();

    expectClosed();
    expect(shows()).toEqual(["false", placement]);
  });

  it.runIf(identifier === "stimeo--command-palette")(
    "filters by the query left where the server now opens what the user has opened",
    async () => {
      await start();
      await open();
      const input = query<HTMLInputElement>("input");
      input.value = "new";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await tick();
      expect([byId("new").hidden, byId("old").hidden]).toEqual([false, true]);

      await morph({ shown: true });

      expect([isShown(), query<HTMLInputElement>("input").value]).toEqual([true, ""]);
      expect([byId("new").hidden, byId("old").hidden]).toEqual([false, false]);
    },
  );

  it.runIf(identifier === "stimeo--command-palette")(
    "toggles the state a morph has just brought",
    async () => {
      await start();
      const palette = application.getControllerForElementAndIdentifier(byId("host"), identifier);
      if (!(palette instanceof CommandPaletteController)) throw new Error("no palette");

      morphElement(byId("page"), page({ shown: true }));
      palette.toggle();
      await tick();

      expect(isShown()).toBe(false);
      expect(document.body.style.overflow).toBe("");
    },
  );

  it.runIf(opensAsRendered)("stays closed in content that is away, which opens later", async () => {
    await start();
    await morph({}, { place: "away" });

    await morph({ shown: true }, { place: "away" });
    expect(isShown()).toBe(false);
    byId("away").hidden = false;
    await tick();

    expect(isShown()).toBe(false);
    expect(document.body.style.overflow).toBe("");
    expect(events).toEqual([]);
  });

  it.runIf(opensAsRendered)("stays open where the `open` Value now says so as well", async () => {
    await start();
    await open();
    query(".second").focus();

    await morph({}, { attributes: `data-${identifier}-open-value="true"` });

    expectOpen(query(".second"));
  });

  it.runIf(opensAsRendered)("follows the server's `open` Value, and gives it back", async () => {
    const attributes = `data-${identifier}-open-value="true"`;
    const value = () => byId("host").getAttribute(`data-${identifier}-open-value`);
    await start();
    byId("trigger").focus();

    await morph({}, { attributes });
    expect(isShown()).toBe(true);
    expect(pressEscape()).toBe(true);
    await morph({}, { attributes });
    expect([isShown(), value()]).toEqual([false, "false"]);
    byId("host").removeAttribute("data-controller");
    await tick();

    expect(value()).toBe("true");
  });

  it.runIf(opensAsRendered)("writes the `open` Value of an element without an id", async () => {
    const attribute = `data-${identifier}-open-value`;
    const rendered = (value: string) => {
      const root = page({}, { attributes: `${attribute}="${value}"` });
      query("#host", root).removeAttribute("id");
      return root;
    };
    const host = () => query(`[data-controller="${identifier}"]`);
    const value = () => host().getAttribute(attribute);
    await start();
    host().removeAttribute("id");
    host().setAttribute(attribute, "false");
    byId("trigger").click();
    expect([isShown(), value()]).toEqual([true, "true"]);

    for (const _ of [1, 2]) {
      morphElement(byId("page"), rendered("false"));
      await tick();
      expect([isShown(), value()]).toEqual([true, "true"]);
    }
    expect(pressEscape()).toBe(true);
    for (const _ of [1, 2]) {
      morphElement(byId("page"), rendered("false"));
      await tick();
      expect([isShown(), value()]).toEqual([false, "false"]);
    }
    morphElement(byId("page"), rendered("true"));
    await tick();

    expect([isShown(), value()]).toEqual([true, "true"]);
  });

  it.runIf(opensAsRendered)("stays as the user leaves what the server opened", async () => {
    await start({ shown: true });
    expect(isShown()).toBe(true);
    expect(pressEscape()).toBe(true);
    events.length = 0;
    byId("outside").focus();

    for (const _ of [1, 2]) await morph({ shown: true });
    expectClosed(byId("outside"));
    await open();
    query(".second").focus();
    await morph({ shown: true });

    expectOpen(query(".second"));
  });

  it.runIf(opensAsRendered)("opens for another item the server renders open", async () => {
    await start({ shown: true });
    expect(pressEscape()).toBe(true);
    events.length = 0;

    await morph({ shown: true, key: 'id="other"' });
    expect(isShown()).toBe(true);
    await morph({ shown: true, key: 'id="third"' });

    expect(surface().contains(document.activeElement)).toBe(true);
    expectOpen(document.activeElement);
  });
});

describe("the rail of a sidebar whose server renders it again", () => {
  const KEY_NAME = "stimeo--sidebar:nav";
  let application: Application;
  const events: string[] = [];
  const report = (event: Event) => events.push(event.type);

  const page = (
    rendered: {
      state?: string;
      attributes?: string;
      key?: string;
      content?: string;
      place?: string;
    } = {},
  ) => {
    const { state = 'data-state="expanded"', attributes = "", key = 'id="surface"' } = rendered;
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = '<div id="here"></div><div id="there"></div>';
    query(`#${rendered.place ?? "here"}`, root).innerHTML = `
      <div id="host" data-controller="stimeo--sidebar" ${attributes}>
        <button id="trigger" type="button" data-stimeo--sidebar-target="trigger"
                data-action="stimeo--sidebar#toggle">Menu</button>
        <aside ${key} class="surface" aria-label="Main" ${state}
               data-stimeo--sidebar-target="panel">${rendered.content ?? '<a href="/a">A</a>'}
        </aside></div>`;
    return root;
  };
  const start = async (rendered: Parameters<typeof page>[0] = {}) => {
    document.body.replaceChildren(page(rendered));
    application = Application.start();
    application.register("stimeo--sidebar", SidebarController);
    await tick();
  };
  const morph = async (rendered: Parameters<typeof page>[0] = {}) => {
    morphElement(byId("page"), page(rendered));
    await tick();
  };
  const toggle = () => byId("trigger").click();
  const state = () => {
    const expanded = byId("trigger").getAttribute("aria-expanded") === "true";
    expect(surface().getAttribute("data-state")).toBe(expanded ? "expanded" : "collapsed");
    return expanded ? "expanded" : "collapsed";
  };
  const saved = 'data-stimeo--sidebar-key-value="nav"';
  const collapsed = 'data-stimeo--sidebar-collapsed-value="true"';

  beforeEach(() => {
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    for (const name of SidebarController.events) {
      document.addEventListener(`stimeo--sidebar:${name}`, report);
    }
  });
  afterEach(() => {
    for (const name of SidebarController.events) {
      document.removeEventListener(`stimeo--sidebar:${name}`, report);
    }
    disconnectAndStopApplication(application);
    localStorage.clear();
    document.body.innerHTML = "";
    events.length = 0;
  });

  it.each([
    ["with an id", { key: 'id="surface"' }],
    ["without one, saying the same", { key: "" }],
    ["without a state of the server's", { state: "" }],
  ])("stays as the user left it %s", async (_, rendered) => {
    await start(rendered);
    toggle();
    events.length = 0;

    for (const _ of [1, 2]) await morph(rendered);

    expect(state()).toBe("collapsed");
    expect(events).toEqual([]);
  });

  it.each([
    ["on the panel", {}, { state: 'data-state="collapsed"' }],
    ["in its Value", { state: "" }, { state: "", attributes: collapsed }],
  ])("follows the server where it changes the state %s", async (_, before, after) => {
    await start(before);

    await morph(after);
    expect(state()).toBe("collapsed");
    toggle();
    events.length = 0;
    await morph(after);
    expect(state()).toBe("expanded");
    toggle();
    events.length = 0;
    await morph(before);

    expect(state()).toBe("expanded");
    expect(events).toEqual([]);
  });

  it("stays as the user left it where the morph moves it, and follows the server there", async () => {
    await start();
    toggle();
    events.length = 0;

    await morph({ place: "there" });
    expect(byId("there").contains(surface())).toBe(true);
    expect(state()).toBe("collapsed");
    await morph({ state: 'data-state="collapsed"' });
    toggle();
    events.length = 0;
    await morph({ state: 'data-state="collapsed"', place: "there" });
    expect(state()).toBe("expanded");
    await morph();

    expect(state()).toBe("expanded");
    expect(events).toEqual([]);
  });

  it("toggles the state a morph has just brought", async () => {
    await start();

    morphElement(byId("page"), page({ state: 'data-state="collapsed"' }));
    toggle();
    await tick();

    expect(state()).toBe("expanded");
    expect(events).toEqual(["stimeo--sidebar:open"]);
  });

  it("knows what the server declares of another element of the same panel", async () => {
    const rendered = { state: 'data-state="collapsed"' };
    await start();
    surface().replaceWith(query(".surface", page(rendered)));
    await tick();
    expect(state()).toBe("expanded");

    await morph(rendered);

    expect(state()).toBe("expanded");
    expect(events).toEqual([]);
  });

  it("follows the state the server changes in the morph that moves it", async () => {
    await start();

    await morph({ state: 'data-state="collapsed"', place: "there" });

    expect(state()).toBe("collapsed");
    expect(events).toEqual([]);
  });

  /** A breakpoint the page is narrower than, so the sidebar overlays it. */
  const narrow = 'data-stimeo--sidebar-breakpoint-value="9999"';
  const stubBreakpoints = () =>
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: !media.includes("9999"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));

  it("stays as the user left it where it moves while it overlays the page", async () => {
    stubBreakpoints();
    await start();
    toggle();
    await morph({ attributes: narrow });
    expect(surface().getAttribute("data-mode")).toBe("overlay");

    await morph({ attributes: narrow, place: "there" });
    await morph({ place: "there" });

    expect(surface().getAttribute("data-mode")).toBe("inline");
    expect(state()).toBe("collapsed");
  });

  it("takes the place of an open overlay in the morph that moves it", async () => {
    stubBreakpoints();
    await start({ attributes: narrow });
    toggle();
    expect(document.body.style.overflow).toBe("hidden");
    events.length = 0;

    await morph({ place: "there" });

    expect(state()).toBe("expanded");
    expect(document.querySelectorAll("[inert]")).toHaveLength(0);
    expect(document.body.style.overflow).toBe("");
    expect(events).toEqual(["stimeo--sidebar:reconcile"]);
  });

  it("leaves a dialog open in it alone where it starts over for another panel", async () => {
    const holding = (title: string) => `<h2>${title}</h2>
      <div data-controller="stimeo--dialog">
        <button id="ask" type="button" data-action="stimeo--dialog#open">Ask</button>
        <div id="inner" role="dialog" aria-label="Inner" hidden
             data-stimeo--dialog-target="dialog"><button type="button">Yes</button></div></div>`;
    await start({ key: "", content: holding("A") });
    application.register("stimeo--dialog", DialogController);
    toggle();
    byId("ask").click();
    expect(byId("inner").hidden).toBe(false);

    await morph({ key: "", content: holding("B") });

    expect(state()).toBe("expanded");
    expect(byId("inner").hidden).toBe(false);
  });

  it("starts over for another panel", async () => {
    await start();
    toggle();
    events.length = 0;

    await morph({ key: 'id="other"' });

    expect(state()).toBe("expanded");
    expect(events).toEqual([]);
  });

  it.each([
    ["stays in another element of the same panel", 'id="surface"', "", "collapsed"],
    ["starts over in another panel", 'id="other"', "", "expanded"],
    ["holds to the preference saved in another panel", 'id="other"', saved, "collapsed"],
  ])("%s", async (_, key, attributes, expected) => {
    await start({ attributes });
    toggle();
    events.length = 0;

    surface().replaceWith(query(".surface", page({ key })));
    await tick();

    expect(state()).toBe(expected);
    expect(events).toEqual([]);
    toggle();
    expect(state()).not.toBe(expected);
  });

  it("holds to the preference saved under its key, whatever the server renders", async () => {
    await start({ attributes: saved });
    toggle();
    events.length = 0;

    await morph({ attributes: saved });
    await morph({ attributes: saved, state: 'data-state="collapsed"' });
    await morph({ attributes: saved });
    await morph({ attributes: saved, key: 'id="other"' });

    expect(state()).toBe("collapsed");
    expect(localStorage.getItem(KEY_NAME)).toBe("1");
    expect(events).toEqual([]);
  });

  it("follows the server under a key nothing is saved for, and saves nothing", async () => {
    await start({ attributes: saved });

    await morph({ attributes: saved, state: 'data-state="collapsed"' });

    expect(state()).toBe("collapsed");
    expect(localStorage.getItem(KEY_NAME)).toBeNull();
  });
});

describe("the query of a command palette whose server renders it again", () => {
  let application: Application;
  /** The page; `value` is the server's own query, which a morph puts into the input. */
  const page = (names: readonly string[], value = 'value="open"') => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = `
      <div id="host" data-controller="stimeo--command-palette">
        ${trigger("stimeo--command-palette")}
        <div id="surface" class="surface" role="dialog" aria-label="Commands" hidden
             data-stimeo--command-palette-target="dialog">
          <input id="input" ${value} role="combobox" aria-label="Search" aria-controls="list"
                 aria-expanded="false" data-stimeo--command-palette-target="input"
                 data-action="input->stimeo--command-palette#filter
                              keydown->stimeo--command-palette#onKeydown">
          <ul id="list" role="listbox" data-stimeo--command-palette-target="list">${names
            .map(
              (name) => `<li id="option-${name}" role="option"
                             data-stimeo--command-palette-target="option">${name}</li>`,
            )
            .join("")}</ul>
          <p id="empty" data-stimeo--command-palette-target="empty" hidden>None</p>
        </div></div>`;
    return root;
  };
  const input = () => query<HTMLInputElement>("#input");
  const shown = () =>
    [...document.querySelectorAll<HTMLElement>("[role=option]")]
      .filter((option) => !option.hidden)
      .map((option) => option.textContent);
  const start = async (names: readonly string[]) => {
    document.body.replaceChildren(page(names));
    application = Application.start();
    application.register("stimeo--command-palette", CommandPaletteController);
    await tick();
    byId("trigger").click();
    input().value = "open";
    input().dispatchEvent(new Event("input", { bubbles: true }));
    typeKey(input(), keyEvent("ArrowDown"));
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("keeps its matches and its active option", async () => {
    await start(["open file", "close", "open folder"]);
    expect(input().getAttribute("aria-activedescendant")).toBe("option-open folder");

    for (const _ of [1, 2]) {
      morphElement(byId("page"), page(["open file", "close", "open folder"]));
      await tick();
    }

    expect(isShown()).toBe(true);
    expect(shown()).toEqual(["open file", "open folder"]);
    expect(input().getAttribute("aria-activedescendant")).toBe("option-open folder");
    expect(byId("option-open folder").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(input());
  });

  it("shows what matches the query a morph leaves in the input", async () => {
    await start(["open file", "close", "open folder"]);

    morphElement(byId("page"), page(["open file", "close", "open folder"], ""));
    await tick();

    expect(input().value).toBe("");
    expect(shown()).toEqual(["open file", "close", "open folder"]);
    expect(input().getAttribute("aria-activedescendant")).toBe("option-open folder");
  });

  it("matches the commands the server adds and takes away", async () => {
    await start(["open file", "close", "open folder"]);

    morphElement(byId("page"), page(["open link", "open file", "quit"]));
    await tick();

    expect(shown()).toEqual(["open link", "open file"]);
    expect(input().getAttribute("aria-activedescendant")).toBe("option-open file");
  });

  /** An option that no page declared, as a script or a Stream appends it. */
  const arrival = (name: string) => {
    const option = document.createElement("li");
    option.id = `option-${name}`;
    option.setAttribute("role", "option");
    option.setAttribute("data-stimeo--command-palette-target", "option");
    option.textContent = name;
    return option;
  };

  it("holds a command the page adds against the query", async () => {
    await start(["open file", "close"]);

    byId("list").append(arrival("open link"), arrival("quit"));
    await tick();

    expect(shown()).toEqual(["open file", "open link"]);
    expect(input().getAttribute("aria-activedescendant")).toBe("option-open file");
    expect(byId("empty").hidden).toBe(true);
  });

  it("holds a command the page adds against the query of before a draft", async () => {
    await start(["open file", "close"]);
    input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input().value = "openｆ";

    byId("list").append(arrival("open link"));
    await tick();

    expect(shown()).toEqual(["open file", "open link"]);
  });

  it("leaves a command the page adds while closed as the page wrote it", async () => {
    await start(["open file", "close"]);
    typeKey(input(), keyEvent("Escape"));

    byId("list").append(arrival("quit"));
    await tick();

    expect(isShown()).toBe(false);
    expect(byId("option-quit").hidden).toBe(false);
    byId("trigger").click();
    expect(shown()).toEqual(["open file", "close", "quit"]);
  });

  it("filters a command added while the element is away from the page", async () => {
    await start(["open file", "close"]);
    const host = byId("host");
    host.remove();
    await tick();

    query("#list", host).append(arrival("open link"), arrival("quit"));
    byId("page").append(host);
    await tick();

    expect(isShown()).toBe(true);
    expect(shown()).toEqual(["open file", "open link"]);
  });

  it("filters and marks a command whose target attribute is away for a moment", async () => {
    await start(["open file", "close", "open folder"]);
    const option = byId("option-open file");
    const target = "data-stimeo--command-palette-target";

    option.removeAttribute(target);
    input().value = "folder";
    input().dispatchEvent(new Event("input", { bubbles: true }));
    option.setAttribute(target, "option");
    await tick();

    expect(shown()).toEqual(["open folder"]);
    expect(input().getAttribute("aria-activedescendant")).toBe("option-open folder");
  });

  it("gives a command that stops being one its attributes back", async () => {
    await start(["open file", "close", "open folder"]);
    const option = byId("option-close");
    expect(option.hidden).toBe(true);

    option.removeAttribute("data-stimeo--command-palette-target");
    await tick();

    expect(option.hidden).toBe(false);
    expect(option.hasAttribute("aria-selected")).toBe(false);
  });
});
