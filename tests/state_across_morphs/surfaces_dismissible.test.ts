import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it } from "vitest";
import { DismissibleController } from "../../src/controllers/dismissible_controller";
import { byId, query } from "../helpers/dom";
import { defineStateAcrossMorphs } from "../helpers/state_across_morphs";
import { disconnectAndStopApplication } from "../helpers/stimulus";
import { tick } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

/** A notice as the server renders it: its words, and what tells it from another one. */
interface Rendered {
  readonly words?: string;
  readonly id?: string;
  readonly hidden?: string;
  readonly mode?: string;
}

const render = (rendered: Rendered = {}, host = 'data-controller="stimeo--dismissible"') => {
  const { words = "Saved", id = 'id="notice"', hidden = "", mode = "hide" } = rendered;
  return `<div id="host" ${host} data-stimeo--dismissible-mode-value="${mode}">
      <div ${id} class="notice" ${hidden} data-stimeo--dismissible-target="root"><p>${words}</p>
        <button type="button" data-action="stimeo--dismissible#dismiss">Close</button></div>
      <a href="#after">After</a></div>`;
};
const notice = () => document.querySelector<HTMLElement>(".notice");
/** What the notice carries, or `null` once it is off the page. */
const shows = () => {
  const root = notice();
  return root && [root.getAttribute("hidden"), root.getAttribute("data-state")];
};
const SHOWN = [null, "open"];
const HIDDEN = ["", "closing"];
const dismiss = () => query(".notice button").click();

defineStateAcrossMorphs([
  {
    name: "dismissible",
    identifier: "stimeo--dismissible",
    controller: DismissibleController,
    page: render({}, "HOST"),
    changed: render({ hidden: 'hidden="until-found"' }, "HOST"),
    act: dismiss,
    shows,
    acted: HIDDEN,
    followed: ["until-found", "open"],
  },
]);

describe("a dismissible whose server renders its notice again", () => {
  let application: Application;
  const events: string[] = [];
  const report = (event: Event) => events.push(event.type);
  const page = (rendered?: Rendered) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = render(rendered);
    return root;
  };
  const start = async (rendered?: Rendered) => {
    document.body.replaceChildren(page(rendered));
    application = Application.start();
    application.register("stimeo--dismissible", DismissibleController);
    await tick();
    document.addEventListener("stimeo--dismissible:dismiss", report);
  };
  const morph = async (rendered?: Rendered) => {
    morphElement(byId("page"), page(rendered));
    await tick();
  };
  const submit = (isSafe: boolean) =>
    document.dispatchEvent(
      new CustomEvent("turbo:submit-end", { detail: { formSubmission: { isSafe } } }),
    );

  afterEach(() => {
    document.removeEventListener("stimeo--dismissible:dismiss", report);
    events.length = 0;
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("keeps its default state where the server renders none", async () => {
    for (const id of ['id="notice"', ""]) {
      await start({ id });
      expect(shows()).toEqual(SHOWN);

      await morph({ id });

      expect(shows()).toEqual(SHOWN);
      disconnectAndStopApplication(application);
    }
  });

  it.each<[string, Rendered, Rendered, boolean]>([
    ["the same notice", {}, {}, false],
    [
      "the same words in other white space",
      { words: "All saved" },
      { words: "All\n  saved" },
      false,
    ],
    ["other words", {}, { words: "Deleted" }, true],
    ["another notice", {}, { id: 'id="other"' }, true],
    ["a notice nothing tells", { id: "" }, { id: "" }, true],
  ])("answers a dismissal with %s", async (_, before, after, isShown) => {
    for (const mode of ["hide", "remove"]) {
      await start({ ...before, mode });
      dismiss();
      await tick();
      expect(events).toHaveLength(1);

      for (const __ of [1, 2]) await morph({ ...after, mode });

      const away = mode === "hide" ? HIDDEN : null;
      expect(shows(), mode).toEqual(isShown ? SHOWN : away);
      expect(events, mode).toHaveLength(1);
      events.length = 0;
      disconnectAndStopApplication(application);
    }
  });

  it.each([
    ["stays away once a search was sent", true],
    ["comes back once a form was sent, and can be dismissed again", false],
  ])("%s", async (_, isSafe) => {
    for (const mode of ["hide", "remove"]) {
      const away = mode === "hide" ? HIDDEN : null;
      await start({ mode });
      dismiss();
      submit(isSafe);
      expect(shows(), mode).toEqual(away);

      await morph({ mode });
      expect(shows(), mode).toEqual(isSafe ? away : SHOWN);
      if (!isSafe) {
        dismiss();
        await morph({ mode });
        expect(shows(), mode).toEqual(away);
      }
      disconnectAndStopApplication(application);
    }
  });

  it.each([true, false])(
    "stays away while the server renders it not (form sent: %s)",
    async (isSent) => {
      for (const mode of ["hide", "remove"]) {
        const away = mode === "hide" ? HIDDEN : null;
        await start({ mode });
        const [host, other] = [byId("host"), document.createElement("section")];
        byId("page").append(other);
        dismiss();
        if (isSent) submit(false);
        expect(shows(), mode).toEqual(away);

        // Moved by the page, and carried to the next one as a `data-turbo-permanent` element is.
        other.append(host);
        await tick();
        expect(shows(), mode).toEqual(away);
        host.remove();
        await tick();
        byId("page").append(host);
        await tick();
        expect(shows(), mode).toEqual(away);

        const link = query('a[href="#after"]');
        morphElement(link, link.cloneNode(true) as Element);
        await tick();
        expect(shows(), mode).toEqual(away);

        other.remove();
        await morph({ mode });
        expect(shows(), mode).toEqual(isSent ? SHOWN : away);
        expect(events, mode).toHaveLength(1);
        events.length = 0;
        disconnectAndStopApplication(application);
      }
    },
  );

  it.each<[string, Rendered, boolean, boolean]>([
    ["the same notice", {}, false, false],
    ["the answer to a form", {}, true, true],
    ["other words", { words: "Deleted" }, false, true],
  ])("follows a morph that moves it, with %s", async (_, after, isSent, isShown) => {
    await start();
    const host = byId("host");
    dismiss();
    if (isSent) submit(false);
    const next = page(after);
    const place = document.createElement("section");
    place.append(query("#host", next));
    next.append(place);

    morphElement(byId("page"), next);
    await tick();

    expect(query("section > #host")).toBe(host);
    expect(shows()).toEqual(isShown ? SHOWN : HIDDEN);
  });

  it.each([
    ["the same notice", {}, false, false],
    ["the answer to a form", {}, true, true],
    ["another notice", { id: 'id="other"' }, false, true],
  ])("goes by the notice where another wrapper holds it: %s", async (_, after, isSent, isShown) => {
    const wrapped = (wrapper: string, rendered?: Rendered) => {
      const root = page(rendered);
      const place = document.createElement("section");
      place.id = wrapper;
      const inside = query(".notice", root);
      inside.replaceWith(place);
      place.append(inside);
      return root;
    };
    await start();
    byId("page").replaceWith(wrapped("one"));
    await tick();
    dismiss();
    if (isSent) submit(false);

    morphElement(byId("page"), wrapped("two", after));
    await tick();

    expect(document.getElementById("one")).toBeNull();
    expect(shows()).toEqual(isShown ? SHOWN : HIDDEN);
  });

  it("takes no words the page writes for a new notice as it moves", async () => {
    await start();
    dismiss();
    query(".notice p").textContent = "Saved a minute ago";
    const other = document.createElement("section");
    byId("page").append(other);

    other.append(byId("host"));
    await tick();

    expect(shows()).toEqual(HIDDEN);
  });

  it("goes by the notice it hid on a page Turbo restores", async () => {
    await start();
    dismiss();
    const copy = document.body.cloneNode(true) as HTMLElement;
    disconnectAndStopApplication(application);
    document.body.replaceChildren(...copy.childNodes);
    application = Application.start();
    application.register("stimeo--dismissible", DismissibleController);
    await tick();

    await morph();
    expect(shows()).toEqual(HIDDEN);
    await morph({ words: "Deleted" });

    expect(shows()).toEqual(SHOWN);
  });
});
