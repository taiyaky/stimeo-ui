import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it } from "vitest";
import { DismissibleController } from "../src/controllers/dismissible_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { byId, query } from "./helpers/dom";
import { keyEvent, press as pressKey, typeKey } from "./helpers/keyboard";
import { recordListeners } from "./helpers/listeners";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { tick } from "./helpers/timing";

/**
 * Behavioral tests for {@link DismissibleController}: removal vs. hide modes,
 * the `dismiss` event, Escape handling, and — its core a11y job — moving focus
 * to a safe place before the close button is removed (WCAG 2.4.3).
 */
describe("DismissibleController", () => {
  let application: Application;

  const start = async (markup: string) => {
    document.body.innerHTML = markup;
    application = Application.start();
    application.register("stimeo--dismissible", DismissibleController);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const remove_markup = `
    <button id="before">Before</button>
    <div data-controller="stimeo--dismissible">
      <div data-stimeo--dismissible-target="root" role="status">
        <p>Saved.</p>
        <button id="close" type="button" aria-label="Close"
                data-action="stimeo--dismissible#dismiss">×</button>
      </div>
    </div>
    <button id="after">After</button>`;

  const host = () => query("[data-controller='stimeo--dismissible']");
  const controller = (element = host()): DismissibleController => {
    const instance = application.getControllerForElementAndIdentifier(
      element,
      "stimeo--dismissible",
    );
    if (!(instance instanceof DismissibleController)) {
      throw new Error("DismissibleController instance not found");
    }
    return instance;
  };
  /** Nullable — used to assert the root is removed in `remove` mode. */
  const maybeRoot = () =>
    document.querySelector<HTMLElement>("[data-stimeo--dismissible-target='root']");
  /** The root, asserted present (`hide` mode and pre-dismiss lookups). */
  const root = () => query("[data-stimeo--dismissible-target='root']");

  it("gives a restored root its own data-state back once it stops being the root", async () => {
    await start(remove_markup);
    expect(root().getAttribute("data-state")).toBe("open");
    application = await restoreFromCache(application, (restored) =>
      restored.register("stimeo--dismissible", DismissibleController),
    );
    const restoredRoot = root();

    restoredRoot.removeAttribute("data-stimeo--dismissible-target");
    controller().rootTargetDisconnected(restoredRoot);

    expect(restoredRoot.hasAttribute("data-state")).toBe(false);
    expect(restoredRoot.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
  });

  it("removes the root from the DOM in remove mode", async () => {
    await start(remove_markup);
    expect(root().getAttribute("data-state")).toBe("open");
    byId("close").click();
    expect(maybeRoot()).toBeNull();
  });

  it("preserves an author-provided initial data-state", async () => {
    await start(`
      <div data-controller="stimeo--dismissible">
        <div data-stimeo--dismissible-target="root" data-state="custom">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
      </div>`);

    expect(root().getAttribute("data-state")).toBe("custom");
  });

  it("removes the host when the root target is omitted", async () => {
    await start(`
      <div id="dismissible" data-controller="stimeo--dismissible">
        <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
      </div>`);

    byId("close").click();

    expect(document.getElementById("dismissible")).toBeNull();
  });

  it("hides (not removes) the root in hide mode", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide">
        <div data-stimeo--dismissible-target="root" role="status">
          <button id="close" type="button" data-action="stimeo--dismissible#dismiss">×</button>
        </div>
      </div>`);
    let mode: string | null = null;
    host().addEventListener("stimeo--dismissible:dismiss", (event) => {
      mode = (event as CustomEvent<{ mode: string }>).detail.mode;
    });

    byId("close").click();

    expect(maybeRoot()).not.toBeNull();
    expect(root().hidden).toBe(true);
    expect(root().getAttribute("data-state")).toBe("closing");
    expect(mode).toBe("hide");
  });

  it("dispatches the resolved mode before removing the root", async () => {
    await start(remove_markup);
    let mode: string | null = null;
    let connectedDuringEvent = false;
    host().addEventListener("stimeo--dismissible:dismiss", (event) => {
      mode = (event as CustomEvent<{ mode: string }>).detail.mode;
      connectedDuringEvent = root().isConnected;
    });
    byId("close").click();
    expect(mode).toBe("remove");
    expect(connectedDuringEvent).toBe(true);
  });

  it("moves focus to the next focusable element when focus was inside", async () => {
    await start(remove_markup);
    const close = byId("close");
    close.focus();
    close.click();
    expect(document.activeElement).toBe(byId("after"));
  });

  it("retreats to the fallback target when provided", async () => {
    await start(`
      <button id="far-away">Far</button>
      <div data-controller="stimeo--dismissible">
        <div data-stimeo--dismissible-target="root" role="status">
          <button id="close" type="button" data-action="stimeo--dismissible#dismiss">×</button>
        </div>
        <button id="near">Near</button>
        <button id="fallback" data-stimeo--dismissible-target="fallback">Undo</button>
      </div>`);
    const close = byId("close");
    close.focus();
    close.click();
    expect(document.activeElement).toBe(byId("fallback"));
  });

  it("skips an unfocusable fallback and unavailable following candidates", async () => {
    await start(`
      <div data-controller="stimeo--dismissible">
        <div data-stimeo--dismissible-target="root">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
        <div id="fallback" data-stimeo--dismissible-target="fallback">Unavailable</div>
        <div hidden><button id="hidden-descendant">Hidden</button></div>
        <div inert><button id="inert-descendant">Inert</button></div>
        <input id="hidden-input" type="hidden">
        <button id="available">Available</button>
      </div>`);
    byId("close").focus();

    byId("close").click();

    expect(document.activeElement).toBe(byId("available"));
  });

  it("uses the shared Tab-stop rules when choosing the following destination", async () => {
    await start(`
      <div data-controller="stimeo--dismissible">
        <div data-stimeo--dismissible-target="root">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
        <fieldset disabled><button id="blocked">Blocked</button></fieldset>
        <details><summary id="summary">More</summary></details>
      </div>`);
    byId("close").focus();

    byId("close").click();

    expect(document.activeElement).toBe(byId("summary"));
  });

  it("ignores a fallback target inside the root", async () => {
    await start(`
      <div data-controller="stimeo--dismissible">
        <div data-stimeo--dismissible-target="root">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
          <button id="fallback" data-stimeo--dismissible-target="fallback">Inside</button>
        </div>
      </div>
      <button id="after">After</button>`);
    byId("close").focus();

    byId("close").click();

    expect(document.activeElement).toBe(byId("after"));
  });

  it("moves focus to the previous focusable element when none follows", async () => {
    await start(`
      <button id="before">Before</button>
      <div data-controller="stimeo--dismissible">
        <div data-stimeo--dismissible-target="root">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
      </div>`);
    byId("close").focus();

    byId("close").click();

    expect(document.activeElement).toBe(byId("before"));
  });

  it("falls back to document.body when no focusable element remains", async () => {
    await start(`
      <div data-controller="stimeo--dismissible">
        <div data-stimeo--dismissible-target="root">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
      </div>`);
    byId("close").focus();

    byId("close").click();

    expect(document.activeElement).toBe(document.body);
  });

  it("falls back to document.body in hide mode too, off the control it hides", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide">
        <div data-stimeo--dismissible-target="root">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
      </div>`);
    byId("close").focus();

    byId("close").click();

    expect(root().hidden).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it.each(["hide", "remove"])(
    "retreats before %s when a body-focus handler returns focus inside",
    async (mode) => {
      await start(
        `<div data-controller="stimeo--dismissible" data-stimeo--dismissible-mode-value="${mode}"><div data-stimeo--dismissible-target="root"><button id="close" data-action="stimeo--dismissible#dismiss">Close</button></div></div>`,
      );
      const close = byId("close");
      let focusRequests = 0;
      let focusDuringDismiss: Element | null = null;
      let connectedDuringDismiss = false;
      let hiddenDuringDismiss: HTMLElement["hidden"] = true;
      const returnFocusInside = () => {
        focusRequests += 1;
        close.focus();
      };
      document.body.addEventListener("focus", returnFocusInside, { once: true });
      host().addEventListener("stimeo--dismissible:dismiss", () => {
        focusDuringDismiss = document.activeElement;
        connectedDuringDismiss = root().isConnected;
        hiddenDuringDismiss = root().hidden;
      });
      try {
        close.focus();
        close.click();
        expect(focusRequests).toBe(1);
        expect(focusDuringDismiss).toBe(document.body);
        expect(connectedDuringDismiss).toBe(true);
        expect(hiddenDuringDismiss).toBe(false);
        expect(document.activeElement).toBe(document.body);
      } finally {
        document.body.removeEventListener("focus", returnFocusInside);
      }
    },
  );

  it("does not move focus when focus was outside the element", async () => {
    await start(remove_markup);
    const before = byId("before");
    before.focus();
    // Dismiss programmatically (not via the close button) so focus stays outside.
    controller().dismiss();
    expect(document.activeElement).toBe(before);
  });

  it("dismisses on Escape when closeOnEscape is set and focus is inside", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div data-stimeo--dismissible-target="root" role="status">
          <button id="close" type="button" data-action="stimeo--dismissible#dismiss">×</button>
        </div>
      </div>`);
    byId("close").focus();
    pressKey(byId("close"), "Escape");
    expect(root().hidden).toBe(true);
  });

  it("does not dismiss on an Escape that cancels an IME composition", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div data-stimeo--dismissible-target="root" role="status">
          <button id="close" type="button" data-action="stimeo--dismissible#dismiss">×</button>
        </div>
      </div>`);
    byId("close").focus();
    // Widget-local half of the shared layered-Escape contract: a composing press
    // steers the IME conversion (e.g. in a text field inside this element),
    // never the element itself.
    pressKey(byId("close"), "Escape", { isComposing: true });
    expect(root().hidden).toBe(false);
  });

  it("consumes the repeats of a held Escape without dismissing", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div data-stimeo--dismissible-target="root" role="status">
          <button id="close" type="button" data-action="stimeo--dismissible#dismiss">×</button>
        </div>
      </div>`);
    expect(pressKey(byId("close"), "Escape", { repeat: true }).defaultPrevented).toBe(true);
    expect(root().hidden).toBe(false);

    pressKey(byId("close"), "Escape");
    expect(root().hidden).toBe(true);
  });

  it("does not dismiss on Escape when closeOnEscape has its false default", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide">
        <div data-stimeo--dismissible-target="root">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
      </div>`);
    byId("close").focus();

    pressKey(byId("close"), "Escape");

    expect(controller().closeOnEscapeValue).toBe(false);
    expect(root().hidden).toBe(false);
  });

  it("does not dismiss on Escape when focus is outside", async () => {
    await start(`
      <button id="outside">Outside</button>
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div data-stimeo--dismissible-target="root">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
      </div>`);
    byId("outside").focus();

    // The host receives a synthetic key while focus remains outside its dismissible root.
    typeKey(host(), "Escape");

    expect(root().hidden).toBe(false);
    expect(document.activeElement).toBe(byId("outside"));
  });

  it("ignores non-Escape keys and an already-handled Escape", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div data-stimeo--dismissible-target="root">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
      </div>`);
    byId("close").focus();
    pressKey(byId("close"), "Enter");
    const handledEscape = keyEvent("Escape");
    handledEscape.preventDefault();

    pressKey(byId("close"), handledEscape);

    expect(root().hidden).toBe(false);
  });

  it("starts handling Escape when closeOnEscape changes to true", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide">
        <div data-stimeo--dismissible-target="root">
          <button id="close">Close</button>
        </div>
      </div>`);
    host().setAttribute("data-stimeo--dismissible-close-on-escape-value", "true");
    controller().closeOnEscapeValueChanged();
    byId("close").focus();

    pressKey(byId("close"), "Escape");

    expect(root().hidden).toBe(true);
  });

  it("stops handling Escape when closeOnEscape changes to false", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div data-stimeo--dismissible-target="root">
          <button id="close">Close</button>
        </div>
      </div>`);
    host().setAttribute("data-stimeo--dismissible-close-on-escape-value", "false");
    controller().closeOnEscapeValueChanged();
    byId("close").focus();

    pressKey(byId("close"), "Escape");

    expect(root().hidden).toBe(false);
  });

  it("detaches its keydown listener when closeOnEscape changes to false", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div data-stimeo--dismissible-target="root">
          <button id="close">Close</button>
        </div>
      </div>`);
    controller().disconnect();
    const ledger = recordListeners();
    try {
      controller().connect();
      expect(ledger.live(host(), "keydown")).toHaveLength(1);

      host().setAttribute("data-stimeo--dismissible-close-on-escape-value", "false");
      controller().closeOnEscapeValueChanged();

      expect(ledger.live(host(), "keydown")).toEqual([]);
    } finally {
      ledger.restore();
    }
  });

  it("keeps dismissing on Escape after the element moves within the page", async () => {
    await start(`
      <div id="first-slot">
        <div data-controller="stimeo--dismissible"
             data-stimeo--dismissible-mode-value="hide"
             data-stimeo--dismissible-close-on-escape-value="true">
          <div data-stimeo--dismissible-target="root">
            <button id="close">Close</button>
          </div>
        </div>
      </div>
      <div id="second-slot"></div>`);
    const element = host();

    // Stimulus reconnects the same controller and, the Value attribute being
    // unchanged, does not deliver its change callback again.
    element.remove();
    await tick();
    byId("second-slot").append(element);
    await tick();
    byId("close").focus();
    pressKey(byId("close"), "Escape");

    expect(root().hidden).toBe(true);
  });

  it("reads closeOnEscape at the press, before its change callback has run", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div data-stimeo--dismissible-target="root">
          <button id="close">Close</button>
        </div>
      </div>`);
    byId("close").focus();
    // A handler earlier on the propagation path turns the Value off during the same
    // dispatch. The change callback runs only after the dispatch returns, so the
    // listener registered for `true` still receives this press.
    byId("close").addEventListener("keydown", () => {
      host().setAttribute("data-stimeo--dismissible-close-on-escape-value", "false");
    });

    pressKey(byId("close"), "Escape");

    expect(root().hidden).toBe(false);
  });

  it("normalizes an unknown mode to remove in behavior and event detail", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="unknown">
        <div data-stimeo--dismissible-target="root">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
      </div>`);
    let mode: string | null = null;
    host().addEventListener("stimeo--dismissible:dismiss", (event) => {
      mode = (event as CustomEvent<{ mode: string }>).detail.mode;
    });

    byId("close").click();

    expect(mode).toBe("remove");
    expect(maybeRoot()).toBeNull();
  });

  it("keeps Escape handling isolated between multiple instances", async () => {
    await start(`
      <div id="first-host" data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div id="first-root" data-stimeo--dismissible-target="root">
          <button id="first-close">First</button>
        </div>
      </div>
      <div id="second-host" data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div id="second-root" data-stimeo--dismissible-target="root">
          <button id="second-close">Second</button>
        </div>
      </div>`);
    byId("first-close").focus();

    pressKey(byId("first-close"), "Escape");

    expect(byId("first-root").hidden).toBe(true);
    expect(byId("second-root").hidden).toBe(false);
  });

  describe("a root that takes over", () => {
    const hide_markup = `
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide">
        <div data-stimeo--dismissible-target="root" role="status">
          <p>Saved.</p>
          <button type="button" aria-label="Close"
                  data-action="stimeo--dismissible#dismiss">×</button>
        </div>
        <p id="elsewhere"></p>
      </div>`;

    /** A copy of `root`, as the server renders it: no `data-state`, not hidden. */
    const freshCopy = (element: HTMLElement): HTMLElement => {
      const copy = element.cloneNode(true) as HTMLElement;
      copy.removeAttribute("data-state");
      copy.hidden = false;
      return copy;
    };

    /** Records everything a takeover must not dispatch, on the host and the document. */
    const recordDispatches = () => {
      const seen: string[] = [];
      const names = ["stimeo--dismissible:dismiss", "change", "reconcile"];
      const listener = (event: Event): void => {
        seen.push(event.type);
      };
      for (const name of names) document.addEventListener(name, listener, true);
      return {
        seen,
        stop: () => {
          for (const name of names) document.removeEventListener(name, listener, true);
        },
      };
    };

    it("writes the open default onto a root that replaces the current one in one task", async () => {
      await start(remove_markup);
      const original = root();
      const successor = freshCopy(original);

      original.replaceWith(successor);
      await tick();

      expect(successor.getAttribute("data-state")).toBe("open");
    });

    it("writes the open default onto a root that stays after an earlier one leaves", async () => {
      await start(remove_markup);
      const original = root();
      const successor = freshCopy(original);
      original.after(successor);
      await tick();

      original.remove();
      await tick();

      expect(root()).toBe(successor);
      expect(successor.getAttribute("data-state")).toBe("open");
    });

    it("writes the open default onto a second root present at connect once the first leaves", async () => {
      await start(`
        <div data-controller="stimeo--dismissible">
          <div id="first-root" data-stimeo--dismissible-target="root">
            <button data-action="stimeo--dismissible#dismiss">Close</button>
          </div>
          <div id="second-root" data-stimeo--dismissible-target="root">
            <button data-action="stimeo--dismissible#dismiss">Close</button>
          </div>
        </div>`);
      const second = byId("second-root");
      expect(byId("first-root").getAttribute("data-state")).toBe("open");
      expect(second.hasAttribute("data-state")).toBe(false);

      query("button", byId("first-root")).click();
      await tick();

      expect(root()).toBe(second);
      expect(second.getAttribute("data-state")).toBe("open");
    });

    it("keeps a data-state the root that takes over was authored with", async () => {
      await start(remove_markup);
      const original = root();
      const successor = freshCopy(original);
      successor.setAttribute("data-state", "custom");

      original.replaceWith(successor);
      await tick();

      expect(successor.getAttribute("data-state")).toBe("custom");
    });

    it("takes over silently, without moving focus", async () => {
      await start(remove_markup);
      const original = root();
      const successor = freshCopy(original);
      byId("before").focus();
      const recording = recordDispatches();

      original.after(successor);
      await tick();
      original.remove();
      await tick();
      recording.stop();

      expect(successor.getAttribute("data-state")).toBe("open");
      expect(recording.seen).toEqual([]);
      expect(document.activeElement).toBe(byId("before"));
    });

    it("dismisses only the root present then: a root arriving after a dismissal is open", async () => {
      await start(hide_markup);
      const dismissed = root();
      query("button", dismissed).click();
      expect(dismissed.hidden).toBe(true);
      expect(dismissed.getAttribute("data-state")).toBe("closing");
      const arrival = freshCopy(dismissed);

      dismissed.replaceWith(arrival);
      await tick();

      expect(arrival.hidden).toBe(false);
      expect(arrival.getAttribute("data-state")).toBe("open");
      query("button", arrival).click();
      expect(arrival.hidden).toBe(true);
      expect(arrival.getAttribute("data-state")).toBe("closing");
    });

    it("writes nothing on the host once the sole root is dismissed and removed", async () => {
      await start(remove_markup);

      byId("close").click();
      await tick();

      expect(maybeRoot()).toBeNull();
      expect(host().hasAttribute("data-state")).toBe(false);
    });

    it("does not throw and writes nothing on the host when the sole root leaves", async () => {
      await start(remove_markup);
      const only = root();

      only.remove();
      // Drive the callback directly, so a throw from it fails this case instead of
      // surfacing outside the test.
      expect(() => controller().rootTargetDisconnected(only)).not.toThrow();
      await tick();

      expect(maybeRoot()).toBeNull();
      expect(host().hasAttribute("data-state")).toBe(false);
    });

    it("writes the open default onto a root that arrives after the sole one left", async () => {
      await start(remove_markup);
      const original = root();
      original.remove();
      await tick();
      const arrival = freshCopy(original);

      host().append(arrival);
      await tick();

      expect(arrival.getAttribute("data-state")).toBe("open");
      expect(host().hasAttribute("data-state")).toBe(false);
    });

    it("writes nothing onto a root that takes over after disconnect()", async () => {
      await start(remove_markup);
      const original = root();
      const successor = freshCopy(original);
      const laterSuccessor = freshCopy(original);
      original.after(successor);
      await tick();

      controller().disconnect();
      original.remove();
      await tick();
      successor.replaceWith(laterSuccessor);
      await tick();

      expect(successor.hasAttribute("data-state")).toBe(false);
      expect(laterSuccessor.hasAttribute("data-state")).toBe(false);
    });

    /** Drops only the root token from `element`, which stays where it is. */
    const dropRootToken = async (element: HTMLElement) => {
      element.removeAttribute("data-stimeo--dismissible-target");
      await tick();
    };

    it("gives a root that stops being one back the data-state it was authored without", async () => {
      await start(remove_markup);
      const departed = root();
      expect(departed.getAttribute("data-state")).toBe("open");

      await dropRootToken(departed);

      expect(departed.hasAttribute("data-state")).toBe(false);
      expect(host().hasAttribute("data-state")).toBe(false);
    });

    it("keeps an authored data-state on a root that stops being one", async () => {
      await start(`
        <div data-controller="stimeo--dismissible">
          <div data-stimeo--dismissible-target="root" data-state="custom">
            <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
          </div>
        </div>`);
      const departed = root();

      await dropRootToken(departed);

      expect(departed.getAttribute("data-state")).toBe("custom");
    });

    it("keeps a data-state the page wrote on a root after the open default", async () => {
      await start(remove_markup);
      const departed = root();
      departed.setAttribute("data-state", "settling");

      await dropRootToken(departed);

      expect(departed.getAttribute("data-state")).toBe("settling");
    });

    it("returns a dismissed root that stops being one to its authored state", async () => {
      await start(hide_markup);
      const departed = root();
      query("button", departed).click();

      await dropRootToken(departed);

      expect(departed.hasAttribute("hidden")).toBe(false);
      expect(departed.hasAttribute("data-state")).toBe(false);
    });

    /**
     * What Stimulus does when the host moves within the page: the same instance
     * disconnects and connects again, its leases still held.
     */
    const moveWithinPage = () => {
      const instance = controller();
      instance.disconnect();
      instance.connect();
    };

    it("returns dismissed attributes when the root stops being one after the host moved", async () => {
      await start(hide_markup);
      const departed = root();
      query("button", departed).click();
      moveWithinPage();

      departed.removeAttribute("data-stimeo--dismissible-target");
      controller().rootTargetDisconnected(departed);

      expect(departed.hasAttribute("hidden")).toBe(false);
      expect(departed.hasAttribute("data-state")).toBe(false);
    });

    it("keeps a data-state the page wrote after the open default once the host moved", async () => {
      await start(remove_markup);
      const departed = root();
      departed.setAttribute("data-state", "settling");
      moveWithinPage();

      departed.removeAttribute("data-stimeo--dismissible-target");
      controller().rootTargetDisconnected(departed);

      expect(departed.getAttribute("data-state")).toBe("settling");
    });

    it("returns dismissed attributes on a restored root that stops being one", async () => {
      await start(hide_markup);
      query("button", root()).click();
      application = await restoreFromCache(application, (restored) =>
        restored.register("stimeo--dismissible", DismissibleController),
      );
      const departed = root();

      departed.removeAttribute("data-stimeo--dismissible-target");
      controller().rootTargetDisconnected(departed);

      expect(departed.hasAttribute("hidden")).toBe(false);
      expect(departed.hasAttribute("data-state")).toBe(false);
      expect(departed.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
    });

    it("gives a restored root that was no longer the first its own data-state back once it stops being one", async () => {
      await start(remove_markup);
      const ahead = document.createElement("div");
      ahead.id = "ahead";
      ahead.setAttribute("data-stimeo--dismissible-target", "root");
      root().before(ahead);
      await tick();
      controller().rootTargetConnected(ahead);
      application = await restoreFromCache(application, (restored) =>
        restored.register("stimeo--dismissible", DismissibleController),
      );
      const later = document.querySelectorAll<HTMLElement>(
        "[data-stimeo--dismissible-target='root']",
      )[1] as HTMLElement;
      expect(later.getAttribute("data-state")).toBe("open");

      await dropRootToken(later);
      controller().rootTargetDisconnected(later);

      expect(later.hasAttribute("data-state")).toBe(false);
      expect(later.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
      expect(query("#ahead").getAttribute("data-state")).toBe("open");
    });

    it("writes the open default onto the root left once the earlier one stops being one", async () => {
      await start(remove_markup);
      const original = root();
      const successor = freshCopy(original);
      original.after(successor);
      await tick();

      await dropRootToken(original);

      expect(root()).toBe(successor);
      expect(original.hasAttribute("data-state")).toBe(false);
      expect(successor.getAttribute("data-state")).toBe("open");
    });

    it("gives the root back the data-state it was authored without when the host loses its controller", async () => {
      await start(remove_markup);
      const departed = root();

      host().removeAttribute("data-controller");
      await tick();

      expect(departed.hasAttribute("data-state")).toBe(false);
    });

    it("keeps the open default on a root that moves within the host", async () => {
      await start(hide_markup);
      const moving = root();

      byId("elsewhere").append(moving);
      await tick();

      expect(root()).toBe(moving);
      expect(moving.getAttribute("data-state")).toBe("open");
    });

    it("keeps the open default on the root when the whole host leaves the page", async () => {
      await start(remove_markup);
      const kept = root();

      host().remove();
      await tick();

      expect(kept.getAttribute("data-state")).toBe("open");
    });
  });

  describe("native radio groups around a dismissed root", () => {
    for (const mode of ["hide", "remove"]) {
      for (const direction of ["next", "previous"]) {
        for (const checked of [false, true]) {
          it(`retreats ${direction} to the ${checked ? "checked" : "directional"} radio in ${mode} mode`, async () => {
            const notice = `<div data-controller="stimeo--dismissible"
              data-stimeo--dismissible-mode-value="${mode}">
              <div data-stimeo--dismissible-target="root">
                <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
              </div>
            </div>`;
            const radios = `<input type="radio" name="choice" id="radio-1">
              <input type="radio" name="choice" id="radio-2" ${checked ? "checked" : ""}>
              <input type="radio" name="choice" id="radio-3">`;
            await start(direction === "next" ? notice + radios : radios + notice);
            byId("close").focus();

            byId("close").click();

            const expected = checked ? "radio-2" : direction === "next" ? "radio-1" : "radio-3";
            expect(document.activeElement).toBe(byId(expected));
          });
        }
      }
    }
  });

  describe("dismissed roots returned to the page", () => {
    const markup = (attributes = "") => `
      <button id="outside">Outside</button>
      <div id="notice" data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide">
        <div id="notice-root" data-stimeo--dismissible-target="root" ${attributes}>
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>
        <div id="destination"></div>
      </div>`;

    const depart = async (element: HTMLElement, departure: "token" | "identifier") => {
      if (departure === "token") element.removeAttribute("data-stimeo--dismissible-target");
      else byId("notice").removeAttribute("data-controller");
      await tick();
    };

    it.each([
      {
        attributes: 'hidden="until-found" data-state="custom"',
        hidden: "until-found",
        state: "custom",
      },
      { attributes: 'hidden="hidden" data-state=""', hidden: "hidden", state: "" },
    ])("returns exact authored values: $attributes", async ({ attributes, hidden, state }) => {
      await start(markup(attributes));
      controller().dismiss();
      const departed = byId("notice-root");
      expect(departed.getAttribute("hidden")).toBe("");
      expect(departed.getAttribute("data-state")).toBe("closing");

      await depart(departed, "token");

      expect(departed.getAttribute("hidden")).toBe(hidden);
      expect(departed.getAttribute("data-state")).toBe(state);
    });

    it.each(["token", "identifier"] as const)(
      "keeps later page writes on %s departure",
      async (departure) => {
        await start(markup());
        byId("close").click();
        const departed = byId("notice-root");
        departed.setAttribute("hidden", "until-found");
        departed.setAttribute("data-state", "page-state");

        await depart(departed, departure);

        expect(departed.getAttribute("hidden")).toBe("until-found");
        expect(departed.getAttribute("data-state")).toBe("page-state");
        expect(departed.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
      },
    );

    it.each(["token", "identifier"] as const)(
      "keeps later page removals on %s departure",
      async (departure) => {
        await start(markup('hidden="until-found" data-state="custom"'));
        controller().dismiss();
        const departed = byId("notice-root");
        departed.removeAttribute("hidden");
        departed.removeAttribute("data-state");

        await depart(departed, departure);

        expect(departed.hasAttribute("hidden")).toBe(false);
        expect(departed.hasAttribute("data-state")).toBe(false);
        expect(departed.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
      },
    );

    it("keeps a dismissal when the root moves inside the same scope", async () => {
      await start(markup());
      byId("close").click();
      const moving = byId("notice-root");

      byId("destination").append(moving);
      await tick();

      expect(moving.hidden).toBe(true);
      expect(moving.getAttribute("data-state")).toBe("closing");
      await depart(moving, "token");
      expect(moving.hasAttribute("hidden")).toBe(false);
      expect(moving.hasAttribute("data-state")).toBe(false);
    });

    it("keeps a dismissal when the whole host moves inside the page", async () => {
      await start(markup());
      byId("close").click();
      const moving = byId("notice");

      document.body.append(moving);
      await tick();

      expect(byId("notice-root").hidden).toBe(true);
      expect(byId("notice-root").getAttribute("data-state")).toBe("closing");
      await depart(byId("notice-root"), "token");
      expect(byId("notice-root").hasAttribute("hidden")).toBe(false);
      expect(byId("notice-root").hasAttribute("data-state")).toBe(false);
    });

    it("keeps a dismissal and its records while the whole host leaves the page", async () => {
      await start(markup());
      byId("close").click();
      const moving = byId("notice");
      const kept = byId("notice-root");
      const attributes = kept.outerHTML;

      moving.remove();
      await tick();

      expect(kept.outerHTML).toBe(attributes);
      document.body.append(moving);
      await tick();
      expect(kept.hidden).toBe(true);
      expect(kept.getAttribute("data-state")).toBe("closing");
      await depart(kept, "token");
      expect(kept.hasAttribute("hidden")).toBe(false);
      expect(kept.hasAttribute("data-state")).toBe(false);
    });

    it("keeps a dismissal on the live page during before-cache", async () => {
      await start(markup());
      byId("close").click();
      const kept = byId("notice-root");
      const attributes = kept.outerHTML;

      document.dispatchEvent(new Event("turbo:before-cache"));
      await tick();

      expect(kept.outerHTML).toBe(attributes);
    });

    it.each([false, true])("returns a dismissed implicit host, restored=%s", async (restored) => {
      await start(`
        <div id="notice" data-controller="stimeo--dismissible"
             data-stimeo--dismissible-mode-value="hide" data-state="custom">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>`);
      byId("close").click();
      if (restored) {
        application = await restoreFromCache(application, (restoredApplication) =>
          restoredApplication.register("stimeo--dismissible", DismissibleController),
        );
      }
      const departed = byId("notice");
      expect(departed.hidden).toBe(true);
      expect(departed.getAttribute("data-state")).toBe("closing");

      await depart(departed, "identifier");

      expect(departed.hasAttribute("hidden")).toBe(false);
      expect(departed.getAttribute("data-state")).toBe("custom");
      expect(departed.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
    });

    it("returns a dismissed implicit host when an explicit root arrives", async () => {
      await start(`
        <div id="notice" data-controller="stimeo--dismissible"
             data-stimeo--dismissible-mode-value="hide">
          <button id="close" data-action="stimeo--dismissible#dismiss">Close</button>
        </div>`);
      byId("close").click();
      const successor = document.createElement("div");
      successor.setAttribute("data-stimeo--dismissible-target", "root");

      byId("notice").append(successor);
      await tick();

      expect(byId("notice").hasAttribute("hidden")).toBe(false);
      expect(byId("notice").hasAttribute("data-state")).toBe(false);
      expect(successor.getAttribute("data-state")).toBe("open");
    });

    it.each([
      { restored: false, departure: "token" },
      { restored: false, departure: "identifier" },
      { restored: true, departure: "token" },
      { restored: true, departure: "identifier" },
    ] as const)(
      "returns hidden and data-state after $departure departure, restored=$restored",
      async ({ restored, departure }) => {
        await start(markup());
        byId("close").click();
        expect(byId("notice-root").hidden).toBe(true);
        expect(byId("notice-root").getAttribute("data-state")).toBe("closing");
        if (restored) {
          application = await restoreFromCache(application, (restoredApplication) =>
            restoredApplication.register("stimeo--dismissible", DismissibleController),
          );
        }
        const departed = byId("notice-root");
        expect(departed.hidden).toBe(true);
        expect(departed.getAttribute("data-state")).toBe("closing");
        byId("outside").focus();
        const dispatched: string[] = [];
        const record = (event: Event) => dispatched.push(event.type);
        const events = ["stimeo--dismissible:dismiss", "change", "reconcile"];
        for (const event of events) document.addEventListener(event, record, true);
        try {
          await depart(departed, departure);
        } finally {
          for (const event of events) document.removeEventListener(event, record, true);
        }
        expect(departed.hasAttribute("hidden")).toBe(false);
        expect(departed.hasAttribute("data-state")).toBe(false);
        expect(departed.getAttributeNames().filter((name) => name.endsWith("-lease"))).toEqual([]);
        expect(document.activeElement).toBe(byId("outside"));
        expect(dispatched).toEqual([]);
      },
    );
  });

  it("has no machine-detectable a11y violations", async () => {
    await start(remove_markup);
    await expectNoA11yViolations(document.body, { rules: { region: { enabled: false } } });
  });

  it("announces the notice content before dismissal", async () => {
    await start(remove_markup);
    const spoken = await captureSpeech({ container: root(), steps: 4 });
    expect(spoken).toEqual(["status", "paragraph", "Saved.", "end of paragraph", "button, Close"]);
  });

  // `disconnect()` must remove the manually-bound Escape listener (it is not a
  // Stimulus `data-action`). Driven directly because `application.stop()` leaves
  // controllers connected — only element detachment / disconnect tears them down.
  it("removes the Escape listener on disconnect", async () => {
    await start(`
      <div data-controller="stimeo--dismissible"
           data-stimeo--dismissible-mode-value="hide"
           data-stimeo--dismissible-close-on-escape-value="true">
        <div data-stimeo--dismissible-target="root" role="status">
          <button id="close" type="button" data-action="stimeo--dismissible#dismiss">×</button>
        </div>
      </div>`);
    controller().disconnect();

    byId("close").focus();
    pressKey(byId("close"), "Escape");
    expect(root().hidden).toBe(false);
  });

  describe("while a target attribute is briefly away", () => {
    const targetAttribute = "data-stimeo--dismissible-target";
    const without = (element: HTMLElement, act: () => void) =>
      gap.withoutAttribute(element, targetAttribute, act);

    it("hides the root, and leaves the controller element alone", async () => {
      await start(remove_markup);
      host().setAttribute("data-stimeo--dismissible-mode-value", "hide");
      const dismissed = root();

      without(dismissed, () => controller().dismiss());
      await tick();

      expect(dismissed.hidden).toBe(true);
      expect(dismissed.getAttribute("data-state")).toBe("closing");
      expect(host().hidden).toBe(false);
      expect(host().hasAttribute("data-state")).toBe(false);
    });

    it("removes the root, and leaves the controller element on the page", async () => {
      await start(remove_markup);
      const element = host();
      const dismissed = root();

      without(dismissed, () => controller().dismiss());

      expect(dismissed.isConnected).toBe(false);
      expect(element.isConnected).toBe(true);
    });

    it("moves focus to the fallback", async () => {
      await start(`
        <button id="before">Before</button>
        <div data-controller="stimeo--dismissible">
          <div data-stimeo--dismissible-target="root">
            <button id="close" type="button" data-action="stimeo--dismissible#dismiss">×</button>
          </div>
          <button id="next">Next</button>
          <button id="fallback" data-stimeo--dismissible-target="fallback">Undo</button>
        </div>`);
      byId("close").focus();

      without(byId("fallback"), () => controller().dismiss());

      expect(document.activeElement).toBe(byId("fallback"));
    });

    it("passes over a fallback that stopped being the target", async () => {
      await start(`
        <button id="before">Before</button>
        <div data-controller="stimeo--dismissible">
          <div data-stimeo--dismissible-target="root">
            <button id="close" type="button" data-action="stimeo--dismissible#dismiss">×</button>
          </div>
          <button id="next">Next</button>
          <button id="fallback" data-stimeo--dismissible-target="fallback">Undo</button>
        </div>`);
      byId("close").focus();
      byId("fallback").removeAttribute(targetAttribute);
      await tick();

      controller().dismiss();

      expect(document.activeElement).toBe(byId("next"));
    });

    it("dismisses the controller element once the root left while it was away", async () => {
      await start(remove_markup);
      const element = host();
      const former = root();
      element.remove();
      await tick();
      former.removeAttribute(targetAttribute);
      document.body.append(element);
      await tick();
      expect(former.hasAttribute("data-state")).toBe(false);
      expect(element.getAttribute("data-state")).toBe("open");

      controller(element).dismiss();

      expect(element.isConnected).toBe(false);
    });

    it("opens the root that stays when another one came and went as it was dismissed", async () => {
      await start(remove_markup);
      const stays = root();
      const passing = stays.cloneNode(true) as HTMLElement;
      passing.id = "passing";
      stays.before(passing);
      controller().dismiss();
      expect(passing.isConnected).toBe(false);
      await tick();

      expect(stays.getAttribute("data-state")).toBe("open");
      controller().dismiss();
      expect(stays.isConnected).toBe(false);
    });
  });
});

/** What DismissibleController reads while the token of one of its targets is briefly away. */
describe("DismissibleController with a target that is briefly not one", () => {
  gap.describeTargetGap([
    ...gap.gapCases(
      "dismissible",
      DismissibleController,
      (part) => `
        <div ${part("root")}><button id="close" type="button">Close</button></div>
        <button id="other" type="button">Other</button>
        <button ${part("fallback")} type="button">Next</button>`,
      'data-stimeo--dismissible-mode-value="hide"',
      {
        root: {
          open: () => {
            gap.firstTarget<HTMLElement>("dismissible", "root").hidden = false;
          },
          close: (controller) => void controller.dismiss?.(),
          attributes: ["hidden", "data-state"],
          former: "own",
          carries: true,
        },
        fallback: gap.read(
          (controller) => {
            byId("close").focus();
            void controller.dismiss?.();
          },
          () => {
            byId("root").hidden = false;
            byId("close").focus();
          },
        ),
      },
    ),
  ]);
});
