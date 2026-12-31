import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoSubmitController } from "../src/controllers/auto_submit_controller";
import { query } from "./helpers/dom";
import { betweenNeighbours, MORPH_PLACES, type MorphPlace } from "./helpers/morph_places";
import { changedAttributes } from "./helpers/mutations";
import { countConnections, countMoves, disconnectAndStopApplication } from "./helpers/stimulus";
import { morphElement } from "./helpers/turbo_morph";

/**
 * A page Turbo morphs inside the debounce window or while the form is on its way. The server
 * knows of neither, so the controller writes the hooks again that a morph took. Turbo itself is
 * loaded here and hears the fetch events too, so they carry the detail it reads.
 */
describe("AutoSubmitController through a page morph", () => {
  let application: Application;
  const seen: string[] = [];
  const note = (event: Event) => seen.push(event.type.replace("stimeo--auto-submit:", ""));
  const types = ["submit", "done", "reconcile"].map((name) => `stimeo--auto-submit:${name}`);

  const form = () => query<HTMLFormElement>("form");
  const hooks = () => [
    form().getAttribute("data-auto-submit-pending"),
    form().getAttribute("aria-busy"),
  ];
  const type = () => query("#q").dispatchEvent(new Event("input", { bubbles: true }));
  /** The request of the one submission of a test, which its end names. */
  const fetchOptions = { headers: {} };
  const request = () =>
    form().dispatchEvent(
      new CustomEvent("turbo:before-fetch-request", {
        bubbles: true,
        cancelable: true,
        detail: { fetchOptions },
      }),
    );
  const end = () =>
    form().dispatchEvent(
      new CustomEvent("turbo:submit-end", {
        bubbles: true,
        detail: { formSubmission: { fetchRequest: { fetchOptions } } },
      }),
    );

  /** The controller around its form, with the attributes and the note the server gave them. */
  const search = (attributes = "", id = "search", text = "1") => `
    <div id="root" data-controller="stimeo--auto-submit" data-stimeo--auto-submit-debounce-value="300">
      <form id="${id}" ${attributes} data-stimeo--auto-submit-target="form"
            data-action="input->stimeo--auto-submit#submit"><input id="q" name="q"><p id="note">${text}</p></form>
    </div>`;

  const open = async (html = search()) => {
    document.body.innerHTML = `<div id="page">${html}</div>`;
    application = Application.start();
    application.register("stimeo--auto-submit", AutoSubmitController);
    await vi.advanceTimersByTimeAsync(0);
    const submit = vi.fn();
    form().requestSubmit = submit;
    return submit;
  };

  /** Morphs the element with `id` into the server's markup for it. */
  const morph = async (html = search(), id = "page") => {
    const rendered = document.createElement("div");
    rendered.innerHTML = `<div id="page">${html}</div>`;
    morphElement(query(`#${id}`), query(`#${id}`, rendered));
    await vi.advanceTimersByTimeAsync(0);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    seen.length = 0;
    for (const name of types) document.addEventListener(name, note);
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    vi.useRealTimers();
    for (const name of types) document.removeEventListener(name, note);
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("keeps the form busy until its submission ends, and gives back the server's value", async () => {
    await open();
    request();
    for (const value of ["", 'aria-busy="false"']) {
      await morph(search(value));
      expect(hooks()).toEqual([null, "true"]);
    }
    end();

    expect(hooks()).toEqual([null, "false"]);
    expect(form().hasAttribute("data-stimeo--auto-submit-aria-busy-lease")).toBe(false);
    expect(seen).toEqual(["done"]);
  });

  it("keeps the pending hook until the submit goes out, once and on time", async () => {
    const submit = await open();
    type();
    await vi.advanceTimersByTimeAsync(200);
    const timers = vi.getTimerCount();
    await morph();
    expect(hooks()).toEqual(["true", null]);
    expect(vi.getTimerCount()).toBe(timers);
    await vi.advanceTimersByTimeAsync(99);
    expect(submit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(submit).toHaveBeenCalledTimes(1);
    expect(form().hasAttribute("data-auto-submit-pending")).toBe(false);
    expect(seen).toEqual(["submit"]);
  });

  it("writes nothing before a submit, after it, and for one Turbo never sent", async () => {
    const submit = await open();
    const written = () => changedAttributes(document.documentElement, () => morph());
    expect(await written()).toEqual([]);

    submit.mockImplementation(() => {
      const event = new SubmitEvent("submit", { cancelable: true });
      form().addEventListener("submit", (declined) => declined.preventDefault(), { once: true });
      form().dispatchEvent(event);
    });
    type();
    await vi.advanceTimersByTimeAsync(300);
    await morph();
    expect(hooks()).toEqual([null, null]);

    request();
    end();
    expect(await written()).toEqual([]);

    document.addEventListener("turbo:before-fetch-request", (held) => held.preventDefault(), {
      once: true,
    });
    request();
    await morph();
    expect(hooks()).toEqual([null, null]);
  });

  it("keeps the form busy for a request that was held back and let go on", async () => {
    await open();
    const hold = (event: Event) => event.preventDefault();
    document.addEventListener("turbo:before-fetch-request", hold, { once: true });
    request();
    await morph();
    form().dispatchEvent(
      new CustomEvent("turbo:submit-start", {
        bubbles: true,
        detail: { formSubmission: { fetchRequest: { fetchOptions } } },
      }),
    );
    await morph();
    expect(hooks()).toEqual([null, "true"]);
    end();

    expect(hooks()).toEqual([null, null]);
  });

  it("leaves a value the page wrote itself when a morph renders another part of the form", async () => {
    await open();
    request();
    form().removeAttribute("aria-busy");
    await morph(search("", "search", "2"), "note");

    expect(query("#note").textContent).toBe("2");
    expect(hooks()).toEqual([null, null]);
  });

  it("marks nothing on a form that took the place of the one on its way", async () => {
    await open();
    const sent = form();
    type();
    request();
    await morph(
      search("", "other")
        .replace("<input", '<b id="q"></b><input')
        .replace('<input id="q"', "<input"),
    );
    expect(form()).not.toBe(sent);
    expect(hooks()).toEqual([null, null]);
    await morph(search("", "other", "2"));

    expect(hooks()).toEqual([null, null]);
    expect(seen).toEqual([]);
  });

  describe("that moves", () => {
    const TARGET = `<form id="search" data-stimeo--auto-submit-target="form"
      data-action="input->stimeo--auto-submit#submit"><input id="q" name="q"></form>`;

    describe.each<[string, string, boolean, (place?: MorphPlace) => string]>([
      ["the controller's element", "root", true, (place) => betweenNeighbours(search(), place)],
      [
        "its form",
        "search",
        false,
        (place) =>
          `<div id="root" data-controller="stimeo--auto-submit">${betweenNeighbours(TARGET, place)}</div>`,
      ],
    ])("%s", (_, id, reconnects, markup) => {
      it.each(MORPH_PLACES)("keeps both hooks when it %s", async (place, moves) => {
        const submit = await open(markup());
        const [moved, sent] = [query(`#${id}`), form()];
        request();
        type();
        const [elementMoves, connections] = [
          countMoves(moved),
          countConnections(AutoSubmitController),
        ];

        await morph(markup(place));
        expect(elementMoves()).toEqual(moves);
        expect(connections()).toEqual(reconnects ? moves : [0, 0]);
        expect([query(`#${id}`), form()]).toEqual([moved, sent]);
        expect(hooks()).toEqual(["true", "true"]);
        end();
        expect(hooks()).toEqual(["true", null]);
        await vi.advanceTimersByTimeAsync(300);

        expect(form().hasAttribute("data-auto-submit-pending")).toBe(false);
        expect(submit).toHaveBeenCalledTimes(1);
        expect(seen).toEqual(["done", "submit"]);
      });
    });
  });
});
