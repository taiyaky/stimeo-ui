import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DialogController } from "../src/controllers/dialog_controller";
import { registerStimeo } from "../src/index";
import { byId } from "./helpers/dom";
import { typeKey } from "./helpers/keyboard";
import { at } from "./helpers/modal_places";
import { openUpperModal, type UpperModal } from "./helpers/modal_stack";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/*
 * A page that puts another surface in the place of the one that closes, and opens it, from
 * inside the report of that close. The modal has not let go of the page yet: it moves onto the
 * new surface, and the way back stays the control focus was on before the first opening.
 */

let application: Application;
let listening: AbortController;
/** The ids focus went through since the modal opened. */
let visited: string[];

const surface = (name: string, target: string, id: string): string => `
  <div id="${id}" role="dialog" aria-label="${id}" ${at(name, target)} hidden>
    <input id="${id}-field" aria-label="Field">
  </div>`;

/** Calls an action of the controller under test. */
const call = (name: string, method: "open" | "close"): void => {
  const found = application.getControllerForElementAndIdentifier(byId("host"), `stimeo--${name}`);
  (found as unknown as Record<"open" | "close", () => void>)[method]();
};

const otherDialog = (): DialogController =>
  application.getControllerForElementAndIdentifier(
    byId("other"),
    "stimeo--dialog",
  ) as DialogController;

const isInert = (id: string): boolean => byId(id).closest("[inert]") !== null;

describe.each([
  ["dialog", "dialog"],
  ["drawer", "panel"],
  ["sidebar", "panel"],
])("%s", (name, target) => {
  beforeEach(async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    document.body.innerHTML = `
      <button type="button" id="opener">Opener</button>
      <div id="host" data-controller="stimeo--${name}">${surface(name, target, "first")}</div>
      <div id="other" data-controller="stimeo--dialog">
        <div id="other-dialog" role="dialog" aria-label="Other" ${at("dialog", "dialog")} hidden>
          <button type="button" id="other-ok">OK</button>
        </div>
      </div>
      <button type="button" id="outside">Outside</button>`;
    application = Application.start();
    registerStimeo(application);
    await tick();
    visited = [];
    listening = new AbortController();
    byId("opener").focus();
    call(name, "open");
    document.addEventListener("focusin", (event) => visited.push((event.target as Element).id), {
      signal: listening.signal,
    });
  });

  afterEach(() => {
    listening.abort();
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  /** Answers the next report of a close with `second`, made ready by `prepare`, and opens it. */
  const reopenOnSecond = (prepare: (second: HTMLElement) => void = () => {}): void => {
    byId("host").addEventListener(
      `stimeo--${name}:close`,
      () => {
        const holder = document.createElement("div");
        holder.innerHTML = surface(name, target, "second");
        const second = holder.firstElementChild as HTMLElement;
        byId("first").replaceWith(second);
        prepare(second);
        call(name, "open");
      },
      { once: true },
    );
  };

  it("takes focus straight to the new surface, and back to the opener in the end", async () => {
    reopenOnSecond();
    call(name, "close");
    await tick();

    expect(byId("second").hidden).toBe(false);
    expect(visited).toEqual(["second-field"]);
    expect(isInert("outside")).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");

    call(name, "close");

    expect(visited).toEqual(["second-field", "opener"]);
    expect(isInert("outside")).toBe(false);
    expect(document.body.style.overflow).toBe("");
  });

  it("returns to an opener that took no focus while the modal was open", async () => {
    const opener = byId("opener") as HTMLButtonElement;
    opener.disabled = true;
    reopenOnSecond();
    call(name, "close");
    await tick();
    opener.disabled = false;

    call(name, "close");

    expect(document.activeElement).toBe(opener);
  });

  it("leaves a dialog the page opened inside the report on top", async () => {
    byId("host").addEventListener(`stimeo--${name}:close`, () => otherDialog().open(), {
      once: true,
    });
    reopenOnSecond();
    call(name, "close");
    await tick();

    expect(isInert("other-dialog")).toBe(false);
    expect(isInert("second")).toBe(true);
    expect(document.activeElement).toBe(byId("other-ok"));

    otherDialog().close();

    expect(document.activeElement).toBe(byId("second-field"));
  });

  it("closes a modal open inside the new surface, which starts closed", async () => {
    let upper: UpperModal | undefined;
    reopenOnSecond((second) => {
      second.hidden = false;
      upper = openUpperModal(second);
    });
    call(name, "close");
    await tick();

    expect(byId("second").contains(document.activeElement)).toBe(true);
    typeKey(document.activeElement as HTMLElement, "Escape");

    expect(upper?.escapes()).toBe(0);
    expect(byId("second").hidden).toBe(true);
    expect(document.activeElement).toBe(byId("opener"));
  });
});
