import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PasswordRevealController } from "../../src/controllers/password_reveal_controller";
import { byId, query } from "../helpers/dom";
import { defineStateAcrossMorphs } from "../helpers/state_across_morphs";
import { disconnectAndStopApplication } from "../helpers/stimulus";
import { flushMicrotasks } from "../helpers/timing";
import { morphElement } from "../helpers/turbo_morph";

interface Rendered {
  readonly type?: string;
  readonly isIdentified?: boolean;
  readonly autoHide?: number;
}

const render = (rendered: Rendered = {}, host = 'data-controller="stimeo--password-reveal"') => {
  const { type = "password", isIdentified = true, autoHide = 0 } = rendered;
  const id = (name: string) => (isIdentified ? `id="${name}"` : "");
  return `<div ${id("host")} class="host" ${host}
      data-stimeo--password-reveal-auto-hide-value="${autoHide}">
      <input ${id("field")} type="${type}" aria-label="Password"
             data-stimeo--password-reveal-target="input">
      <button ${id("toggle")} type="button" aria-pressed="false" aria-label="Show password"
              data-stimeo--password-reveal-target="toggle"
              data-action="stimeo--password-reveal#toggle">
        <span ${id("off")} data-stimeo--password-reveal-target="offLabel">Show</span>
        <span ${id("on")} class="on" hidden
              data-stimeo--password-reveal-target="onLabel">Hide</span></button></div>`;
};
const field = () => query("input") as HTMLInputElement;
const toggle = () => query("button").click();
const shows = () => [
  field().type,
  query("button").getAttribute("aria-pressed"),
  query(".host").getAttribute("data-state"),
  query(".on").hidden,
];
const SHOWN = ["text", "true", "visible", false];
const MASKED = ["password", "false", "hidden", true];

defineStateAcrossMorphs([
  {
    name: "password-reveal",
    identifier: "stimeo--password-reveal",
    controller: PasswordRevealController,
    page: render({}, "HOST"),
    changed: render({ type: "PASSWORD" }, "HOST"),
    act: toggle,
    shows,
    acted: SHOWN,
    followed: MASKED,
    goesOn: () => {
      toggle();
      expect(shows()).toEqual(MASKED);
    },
  },
]);

describe("a password field whose server renders it again", () => {
  let application: Application;
  const events: boolean[] = [];
  const report = (event: Event) => events.push((event as CustomEvent).detail.visible);
  const page = (rendered?: Rendered) => {
    const root = document.createElement("main");
    root.id = "page";
    root.innerHTML = render(rendered);
    return root;
  };
  const start = async (rendered?: Rendered) => {
    document.body.replaceChildren(page(rendered));
    application = Application.start();
    application.register("stimeo--password-reveal", PasswordRevealController);
    await flushMicrotasks();
    document.addEventListener("stimeo--password-reveal:toggle", report);
  };
  const morph = async (rendered?: Rendered) => {
    morphElement(byId("page"), page(rendered));
    await flushMicrotasks();
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.removeEventListener("stimeo--password-reveal:toggle", report);
    events.length = 0;
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  it("masks a field nothing tells from another one", async () => {
    await start({ isIdentified: false });
    toggle();

    await morph({ isIdentified: false });

    expect(shows()).toEqual(MASKED);
    expect(events).toEqual([true]);
  });

  it("masks a shown field on time, whatever the server renders again meanwhile", async () => {
    await start({ autoHide: 1000 });
    toggle();
    vi.advanceTimersByTime(600);
    await morph({ autoHide: 1000 });
    expect(shows()).toEqual(SHOWN);

    vi.advanceTimersByTime(399);
    expect(shows()).toEqual(SHOWN);
    vi.advanceTimersByTime(1);

    expect(shows()).toEqual(MASKED);
    expect(events).toEqual([true, false]);
  });

  it("times nothing more for a field the server masked", async () => {
    await start({ autoHide: 1000 });
    toggle();
    await morph({ autoHide: 1000, type: "PASSWORD" });
    expect(shows()).toEqual(MASKED);

    vi.advanceTimersByTime(5000);

    expect(events).toEqual([true]);
  });

  it("masks in time a field the server shows", async () => {
    await start({ autoHide: 1000 });
    await morph({ autoHide: 1000, type: "text" });
    expect(shows()).toEqual(SHOWN);
    expect(events).toEqual([]);

    vi.advanceTimersByTime(1000);

    expect(shows()).toEqual(MASKED);
  });

  it("stays masked through a morph that follows turbo:before-cache", async () => {
    await start();
    toggle();
    document.dispatchEvent(new CustomEvent("turbo:before-cache"));

    await morph();

    expect(shows()).toEqual(MASKED);
    expect(events).toEqual([true]);
  });

  it("gives data-state back where the page takes the controller off", async () => {
    await start();
    toggle();

    byId("host").removeAttribute("data-controller");
    await flushMicrotasks();

    expect(byId("host").hasAttribute("data-state")).toBe(false);
    expect(field().type).toBe("password");
  });

  it("keeps data-state where it leaves the page as a whole", async () => {
    await start();
    toggle();
    const host = byId("host");

    host.remove();
    await flushMicrotasks();

    expect(host.getAttribute("data-state")).toBe("visible");
  });
});
