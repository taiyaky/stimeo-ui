import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FrameLoadingController } from "../src/controllers/frame_loading_controller";
import { query } from "./helpers/dom";
import { betweenNeighbours, MORPH_PLACES } from "./helpers/morph_places";
import { countConnections, disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";
import { morphElement } from "./helpers/turbo_morph";

/**
 * A page Turbo morphs while a frame of it loads. The server knows nothing of the load: the
 * loading state stays on an element with an `id`, and is written again on any other. Turbo
 * itself is loaded here and hears the fetch events too, so they carry the detail it reads.
 */
describe("FrameLoadingController through a page morph", () => {
  let application: Application;

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  const frame = () => query("[data-controller='stimeo--frame-loading']");
  const skeleton = () => query("[data-stimeo--frame-loading-target='skeleton']");
  const content = () => query("[data-stimeo--frame-loading-target='content']");
  const fire = (type: string) =>
    frame().dispatchEvent(
      new CustomEvent(type, { bubbles: true, detail: { fetchOptions: { headers: {} } } }),
    );
  const SKELETON = '<div data-stimeo--frame-loading-target="skeleton" hidden></div>';
  const OVERLAY = '<div data-stimeo--frame-loading-target="overlay" hidden></div>';
  const serverContent = (attrs = "") =>
    `<div data-stimeo--frame-loading-target="content" ${attrs}><button id="inside">x</button></div>`;
  const mount = async () => {
    document.body.innerHTML = `<div data-controller="stimeo--frame-loading">${SKELETON}${OVERLAY}${serverContent()}</div>`;
    application = Application.start();
    application.register("stimeo--frame-loading", FrameLoadingController);
    await tick();
  };
  /** Morphs the frame into what the server renders, which knows nothing of the load. */
  const morph = async (content = serverContent()) => {
    const rendered = document.createElement("div");
    rendered.setAttribute("data-controller", "stimeo--frame-loading");
    rendered.innerHTML = `${SKELETON}${OVERLAY}${content}`;
    morphElement(frame(), rendered);
    await tick();
  };
  const state = () => ({
    busy: frame().getAttribute("aria-busy"),
    hook: frame().getAttribute("data-frame-loading"),
    skeleton: !skeleton().hidden,
    overlay: !query("[data-stimeo--frame-loading-target='overlay']").hidden,
    inert: content().getAttribute("inert"),
  });
  const LOADING = { busy: "true", hook: "true", skeleton: true, overlay: true, inert: "" };
  const IDLE = { busy: null, hook: null, skeleton: false, overlay: false, inert: null };

  it("keeps the loading state, silently, and gives back what the server sent at the end", async () => {
    await mount();
    const events: string[] = [];
    for (const type of ["start", "end", "reconcile"]) {
      frame().addEventListener(`stimeo--frame-loading:${type}`, () => events.push(type));
    }
    fire("turbo:before-fetch-request");
    expect(state()).toEqual(LOADING);

    await morph();
    expect(state()).toEqual(LOADING);
    expect(events).toEqual(["start"]);

    fire("turbo:frame-load");
    expect(state()).toEqual(IDLE);
    expect(events).toEqual(["start", "end"]);
  });

  it("leaves content the server now sends inert as its author wrote it", async () => {
    await mount();
    fire("turbo:before-fetch-request");
    await morph(serverContent('inert="inert"'));
    expect(state()).toEqual({ ...LOADING, inert: "inert" });
    fire("turbo:frame-load");
    expect(state()).toEqual({ ...IDLE, inert: "inert" });
  });

  it("writes nothing onto a frame that is not loading, or has disconnected", async () => {
    await mount();
    await morph();
    expect(state()).toEqual(IDLE);

    fire("turbo:before-fetch-request");
    disconnectAndStopApplication(application);
    await morph();
    expect(state()).toEqual(IDLE);
  });

  it("gives focus back to the control the load took it from", async () => {
    await mount();
    query("#inside").focus();
    fire("turbo:before-fetch-request");
    await morph();
    fire("turbo:frame-load");
    expect(document.activeElement).toBe(query("#inside"));
  });

  /**
   * The frame may come out of the morph elsewhere on the page. Stimulus then disconnects and
   * connects its controller, once for each time the morph took the element out.
   */
  describe("that moves the frame", () => {
    const frameMarkup = (attrs = "", content = serverContent()) =>
      `<div id="frame" data-controller="stimeo--frame-loading" ${attrs}>${SKELETON}${OVERLAY}${content}</div>`;

    /** Opens a page with the frame between its two neighbours, and starts a load of it. */
    const open = async (attrs = "", root = "html") => {
      document.body.innerHTML = `<div id="page"><div id="scope">${betweenNeighbours(frameMarkup(attrs))}</div></div>`;
      application = Application.start(query(root));
      application.register("stimeo--frame-loading", FrameLoadingController);
      await tick();
      const events: string[] = [];
      for (const type of ["start", "end", "reconcile"]) {
        frame().addEventListener(`stimeo--frame-loading:${type}`, () => events.push(type));
      }
      fire("turbo:before-fetch-request");
      return events;
    };
    /** Morphs the page into `scope` and what follows it, up to the first microtask. */
    const morphPage = (scope: string, after = "") => {
      const rendered = document.createElement("div");
      rendered.id = "page";
      rendered.innerHTML = `<div id="scope">${scope}</div>${after}`;
      morphElement(query("#page"), rendered);
    };
    const records = () =>
      [frame(), ...frame().querySelectorAll("*")].flatMap((element) =>
        element.getAttributeNames().filter((name) => name.endsWith("-lease")),
      );

    it.each(MORPH_PLACES)("keeps the loading state when it %s", async (place, moves) => {
      const events = await open();
      const loading = frame();
      const connections = countConnections(FrameLoadingController);

      morphPage(betweenNeighbours(frameMarkup('aria-busy="false"'), place));
      expect(frame()).toBe(loading);
      // The server renders another `aria-busy` than before, and nothing new for the hook.
      expect(loading.getAttribute("aria-busy")).toBe("false");
      expect(loading.getAttribute("data-frame-loading")).toBe("true");
      await tick();
      expect(connections()).toEqual(moves);
      expect(state()).toEqual(LOADING);
      expect(events).toEqual(["start"]);

      fire("turbo:frame-load");
      expect(state()).toEqual({ ...IDLE, busy: "false" });
      expect(records()).toEqual([]);
      expect(events).toEqual(["start", "end"]);
    });

    it.each(MORPH_PLACES)("gives focus back at the end of the load when it %s", async (place) => {
      await open();
      fire("turbo:frame-load");
      query("#inside").focus();
      fire("turbo:before-fetch-request");
      expect(document.activeElement).toBe(document.body);

      morphPage(betweenNeighbours(frameMarkup(), place));
      await tick();
      expect(document.activeElement).toBe(document.body);

      fire("turbo:frame-load");
      expect(document.activeElement).toBe(query("#inside"));
    });

    it("leaves what the page wrote itself on a frame that moves without a morph", async () => {
      await open();
      const connections = countConnections(FrameLoadingController);
      frame().setAttribute("aria-busy", "page");
      query("#aside").append(frame());
      await tick();
      expect(connections()).toEqual([1, 1]);
      expect(state()).toEqual({ ...LOADING, busy: "page" });
    });

    it("leaves content the server sends inert to its author", async () => {
      await open();
      const connections = countConnections(FrameLoadingController);
      morphPage(
        betweenNeighbours(
          frameMarkup("", serverContent('inert="inert"')),
          "goes into its neighbour",
        ),
      );
      await tick();
      expect(connections()).toEqual([1, 1]);
      expect(state()).toEqual({ ...LOADING, inert: "inert" });
      fire("turbo:frame-load");
      expect(state()).toEqual({ ...IDLE, inert: "inert" });
      expect(records()).toEqual([]);
    });

    it.each([
      ["off the page", false, ""],
      ["out of its application", true, frameMarkup('aria-busy="false"')],
    ])("gives everything back when it goes %s", async (_, stays, after) => {
      const events = await open('aria-busy="false"', "#scope");
      const left = frame();
      const connections = countConnections(FrameLoadingController);

      morphPage(betweenNeighbours(""), after);
      const writes = vi.spyOn(left, "setAttribute");
      await tick();
      expect(connections()).toEqual([1, 0]);
      expect(left.isConnected).toBe(stays);
      expect(writes).not.toHaveBeenCalledWith("aria-busy", "true");
      if (!stays) document.body.append(left);
      expect(state()).toEqual({ ...IDLE, busy: "false" });
      expect(records()).toEqual([]);
      expect(events).toEqual(["start"]);
    });
  });
});
