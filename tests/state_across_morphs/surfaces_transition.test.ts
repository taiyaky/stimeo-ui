import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TransitionController } from "../../src/controllers/transition_controller";
import { byId, query } from "../helpers/dom";
import { defineStateAcrossMorphs } from "../helpers/state_across_morphs";
import { disconnectAndStopApplication } from "../helpers/stimulus";
import { flushMicrotasks } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

const CONTROLLER = 'data-controller="stimeo--transition"';
const STAGES = `data-stimeo--transition-enter-value="easing"
  data-stimeo--transition-enter-from-value="from" data-stimeo--transition-enter-to-value="to"
  data-stimeo--transition-leave-value="easing" data-stimeo--transition-leave-from-value="to"
  data-stimeo--transition-leave-to-value="from" data-stimeo--transition-timeout-value="200"`;
/** The element the way the server renders it, with a `hidden` attribute or none. */
const render = (hidden: string, id = 'id="host"', attributes = `${CONTROLLER} ${STAGES}`) =>
  `<div ${id} class="box" ${attributes} ${hidden}
        data-action="toggle->stimeo--transition#toggle"><button type="button">In</button></div>`;
const box = () => query(".box");
const shows = () => [box().getAttribute("hidden"), box().getAttribute("data-transition-state")];
const toggle = () => box().dispatchEvent(new CustomEvent("toggle"));
const SHOWN = [null, "entered"];
const HIDDEN = ["", "left"];

defineStateAcrossMorphs(
  [
    { name: "transition the user shows", hidden: "hidden", acted: SHOWN },
    { name: "transition the user hides", hidden: "", acted: HIDDEN },
  ].map(({ name, hidden, acted }) => ({
    name,
    identifier: "stimeo--transition",
    controller: TransitionController,
    page: render(hidden, 'id="host"', "HOST"),
    changed: render('hidden="until-found"', 'id="host"', "HOST"),
    // Nothing is declared to run, so it settles in the frame that would start it.
    act: async () => {
      toggle();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    },
    shows,
    acted,
    followed: ["until-found", "left"],
  })),
);

describe("a transition whose server renders its element again", () => {
  let application: Application;
  const events: string[] = [];
  const report = (event: Event) => events.push(event.type.replace("stimeo--transition:", ""));
  const names = TransitionController.events.map((name) => `stimeo--transition:${name}`);
  const page = (...rendered: Parameters<typeof render>) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = `${render(...rendered)}<a id="after" href="#after">After</a>`;
    return root;
  };
  const start = async (...rendered: Parameters<typeof render>) => {
    document.body.replaceChildren(page(...rendered));
    application = Application.start();
    application.register("stimeo--transition", TransitionController);
    await flushMicrotasks();
    for (const name of names) document.addEventListener(name, report);
  };
  const morph = async (...rendered: Parameters<typeof render>) => {
    morphElement(byId("page"), page(...rendered));
    await flushMicrotasks();
  };
  const classes = () => [...box().classList].join(" ");
  const RECORD = "data-stimeo--transition-staged";

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    for (const name of names) document.removeEventListener(name, report);
    events.length = 0;
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it.each([
    ["enter", "hidden", [null, "entering"], SHOWN, "entered", "from", "to"],
    ["leave", "", [null, "leaving"], HIDDEN, "left", "to", "from"],
  ])("runs an %s to its end", async (_, hidden, running, settled, event, from, to) => {
    await start(hidden);
    toggle();
    expect(classes()).toBe(`box easing ${from}`);

    await morph(hidden);
    expect(shows()).toEqual(running);
    expect(classes()).toBe(`box easing ${from}`);
    expect(box().getAttribute(RECORD)).toBe(JSON.stringify(["easing", from]));
    vi.advanceTimersByTime(16);
    await morph(hidden);
    expect(classes()).toBe(`box easing ${to}`);
    expect(box().getAttribute(RECORD)).toBe(JSON.stringify(["easing", to]));
    expect(box().inert).toBe(event === "left");
    expect(events).toEqual([]);
    vi.advanceTimersByTime(300);

    expect(shows()).toEqual(settled);
    expect(classes()).toBe("box");
    expect(box().hasAttribute(RECORD)).toBe(false);
    expect(box().inert).toBe(false);
    expect(events).toEqual([event]);
  });

  it.each([
    [
      "shows another hidden on an enter",
      "hidden",
      'hidden="until-found"',
      'id="host"',
      "until-found",
    ],
    ["hides a leave", "", "hidden", 'id="host"', ""],
    ["renders an enter nothing tells from another", "hidden", "hidden", "", ""],
  ])("ends a transition, silently, where the server %s", async (_, before, after, id, hidden) => {
    await start(before, id);
    toggle();
    vi.advanceTimersByTime(16);

    await morph(after, id);
    vi.advanceTimersByTime(300);

    expect(shows()).toEqual([hidden, "left"]);
    expect(classes()).toBe("box");
    expect(box().inert).toBe(false);
    expect(events).toEqual([]);
  });

  it("turns from the state the server has just rendered", async () => {
    await start("hidden", "");
    toggle();
    vi.advanceTimersByTime(300);
    morphElement(byId("page"), page("hidden", ""));

    toggle();
    vi.advanceTimersByTime(300);

    expect(shows()).toEqual(SHOWN);
    expect(events).toEqual(["entered", "entered"]);
  });

  it("shows again an element the server has just hidden", async () => {
    await start("");
    morphElement(byId("page"), page("hidden"));

    toggle();
    vi.advanceTimersByTime(300);

    expect(shows()).toEqual(SHOWN);
    expect(events).toEqual(["entered"]);
  });

  it("moves focus out of an element the server hides", async () => {
    await start("");
    query("button").focus();

    await morph("hidden");

    expect(shows()).toEqual(HIDDEN);
    expect(document.activeElement).toBe(byId("after"));
  });

  it("goes on with an element a focus handler shows again as the server hides it", async () => {
    await start("");
    query("button").focus();
    byId("after").addEventListener("focus", () => toggle(), { once: true });

    await morph("hidden");
    expect(shows()).toEqual([null, "entering"]);
    vi.advanceTimersByTime(300);

    expect(shows()).toEqual(SHOWN);
    expect(events).toEqual(["entered"]);
  });

  it("gives the author's values back where the page takes the controller off", async () => {
    await start("hidden");
    toggle();
    vi.advanceTimersByTime(300);

    box().removeAttribute("data-controller");
    await flushMicrotasks();

    expect(shows()).toEqual(["", null]);
  });

  it("keeps its state where it leaves the page as a whole", async () => {
    await start("hidden");
    toggle();
    vi.advanceTimersByTime(300);
    const element = box();

    element.remove();
    await flushMicrotasks();

    expect(element.hidden).toBe(false);
    expect(element.getAttribute("data-transition-state")).toBe("entered");
  });
});
