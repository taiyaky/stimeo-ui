import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DialogController } from "../src/controllers/dialog_controller";
import { DrawerController } from "../src/controllers/drawer_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { query } from "./helpers/dom";
import { press as keyboardPress, keyEvent } from "./helpers/keyboard";
import { askToOpen, INNER_DIALOG } from "./helpers/modal_places";
import {
  dropInertAndRecords,
  expectUpperModalOnTop,
  openUpperModal,
  TARGET_SWAPS,
} from "./helpers/modal_stack";
import { captureSpeech } from "./helpers/speech";
import { captureStateEvents } from "./helpers/state_events";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import * as gap from "./helpers/target_gap";
import { flushMicrotasks, tick } from "./helpers/timing";
import { morphElement } from "./helpers/turbo_morph";

const markup = (placement = "right") => `
  <p id="background">Background</p>
  <div data-controller="stimeo--drawer" data-stimeo--drawer-placement-value="${placement}">
    <button id="trigger" data-stimeo--drawer-target="trigger"
            data-action="stimeo--drawer#open">Open</button>
    <div data-stimeo--drawer-target="overlay"
         data-action="click->stimeo--drawer#closeOnBackdrop">
      <div data-stimeo--drawer-target="panel" role="dialog" aria-modal="true"
             aria-labelledby="drawer-title" data-state="closed" hidden>
        <h2 id="drawer-title">Settings</h2>
        <button id="inside">Save</button>
        <button id="close" data-action="stimeo--drawer#close">Close</button>
      </div>
    </div>
  </div>`;

const transitionStyle = (
  property = "transform",
  duration = "0.2s",
  delay = "0s",
): CSSStyleDeclaration =>
  ({
    transitionProperty: property,
    transitionDuration: duration,
    transitionDelay: delay,
  }) as CSSStyleDeclaration;

/** Creates the minimal Web Animations view exposed by a running CSS transition. */
const runningTransition = (propertyName: string): CSSTransition =>
  ({
    playState: "running",
    transitionProperty: propertyName,
  }) as CSSTransition;

const dispatchPanelTransition = (
  panel: HTMLElement,
  type: "transitionend" | "transitioncancel",
  propertyName: string,
): void => {
  const event = new Event(type);
  Object.defineProperty(event, "propertyName", { value: propertyName });
  panel.dispatchEvent(event);
};

/**
 * Behavioral tests for {@link DrawerController}: the APG modal contract,
 * `data-state` and `data-placement` reflection, deferred hiding, focus trapping,
 * overlay-only backdrop dismissal, and teardown.
 *
 * happy-dom reports no transition duration, so ordinary close assertions hide
 * synchronously. Dedicated cases stub transition properties to exercise deferred
 * hiding, terminal events, fallback, and target replacement.
 */
describe("DrawerController", () => {
  let application: Application;

  beforeEach(async () => {
    document.body.innerHTML = markup();
    application = Application.start();
    application.register("stimeo--drawer", DrawerController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    document.body.style.overflow = "";
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const trigger = () => document.getElementById("trigger") as HTMLButtonElement;
  const panel = () =>
    document.querySelector<HTMLElement>("[data-stimeo--drawer-target='panel']") as HTMLElement;
  const overlay = () =>
    document.querySelector<HTMLElement>("[data-stimeo--drawer-target='overlay']") as HTMLElement;
  const drawerController = () => {
    const root = trigger().parentElement;
    if (!root) throw new Error("drawer root not found");
    const instance = application.getControllerForElementAndIdentifier(root, "stimeo--drawer");
    if (!(instance instanceof DrawerController)) throw new Error("drawer controller not found");
    return instance;
  };

  it("starts closed with data-state='closed' and hidden", () => {
    expect(panel().hidden).toBe(true);
    expect(panel().getAttribute("data-state")).toBe("closed");
    expect(overlay().hidden).toBe(true);
  });

  it("reflects the placement value as data-placement", () => {
    expect(panel().getAttribute("data-placement")).toBe("right");
  });

  it("re-reflects data-placement when the placement value changes at runtime", () => {
    const root = document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement;
    const controller = application.getControllerForElementAndIdentifier(
      root,
      "stimeo--drawer",
    ) as DrawerController;
    root.setAttribute("data-stimeo--drawer-placement-value", "bottom");
    // The test stays synchronous, so it calls placementValueChanged directly instead of
    // waiting for the MutationObserver delivery; the callback re-reads the updated value
    // getter.
    controller.placementValueChanged();
    expect(panel().getAttribute("data-placement")).toBe("bottom");
  });

  it("keeps a retained drawer open when a placement update carries stale state", async () => {
    const root = trigger().parentElement as HTMLElement;
    const focused = panel().querySelector<HTMLButtonElement>("#close") as HTMLButtonElement;
    trigger().focus();
    trigger().click();
    focused.focus();
    expect(document.activeElement).toBe(focused);
    const events = captureStateEvents("stimeo--drawer", ["open", "close"], root);

    panel().setAttribute("data-state", "closed");
    overlay().setAttribute("data-state", "closed");
    root.setAttribute("data-stimeo--drawer-placement-value", "bottom");
    await tick();

    expect(panel().getAttribute("data-placement")).toBe("bottom");
    expect(panel().getAttribute("data-state")).toBe("open");
    expect(overlay().getAttribute("data-state")).toBe("open");
    expect(panel().hidden).toBe(false);
    expect(overlay().hidden).toBe(false);
    expect(document.activeElement).toBe(focused);
    expect(events.names()).toEqual([]);

    keyboardPress(focused, "Escape");
    expect(panel().hidden).toBe(true);
    expect(document.activeElement).toBe(trigger());
    expect(events.names()).toEqual(["close"]);
    events.stop();
  });

  it("reflects data-placement again when it reconnects onto a panel without one", () => {
    const root = document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement;
    const controller = application.getControllerForElementAndIdentifier(
      root,
      "stimeo--drawer",
    ) as DrawerController;
    controller.disconnect();
    panel().removeAttribute("data-placement");

    controller.connect();

    expect(panel().getAttribute("data-placement")).toBe("right");
  });

  it("keeps a drawer closed when the page closes its panel while detached", async () => {
    const instance = drawerController();
    const root = instance.element;
    const currentPanel = panel();
    instance.open();

    root.remove();
    await tick();
    currentPanel.setAttribute("data-state", "closed");
    currentPanel.hidden = true;
    root.setAttribute("data-stimeo--drawer-open-value", "false");
    document.body.append(root);
    await tick();

    expect(drawerController()).toBe(instance);
    expect(currentPanel.getAttribute("data-state")).toBe("closed");
    expect(currentPanel.hidden).toBe(true);
    expect(overlay().hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
    expect(document.querySelector("[inert]")).toBeNull();
  });

  it("opens: reveals the panel, syncs data-state, and locks scroll", () => {
    trigger().focus();
    trigger().click();
    expect(panel().hidden).toBe(false);
    expect(panel().getAttribute("data-state")).toBe("open");
    expect(overlay().getAttribute("data-state")).toBe("open");
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("moves focus to the first focusable element in the panel", () => {
    trigger().click();
    expect(document.activeElement).toBe(document.getElementById("inside"));
  });

  it("closes: syncs data-state and (transition done) applies hidden", () => {
    trigger().focus();
    trigger().click();
    document.getElementById("close")?.click();
    expect(panel().getAttribute("data-state")).toBe("closed");
    expect(panel().hidden).toBe(true);
    expect(overlay().hidden).toBe(true);
    expect(document.activeElement).toBe(trigger());
  });

  it("closes on Escape and restores focus", () => {
    trigger().focus();
    trigger().click();
    keyboardPress(document.activeElement as HTMLElement, "Escape");
    expect(panel().getAttribute("data-state")).toBe("closed");
    expect(document.activeElement).toBe(trigger());
  });

  it("closes when the overlay itself is clicked", () => {
    trigger().click();
    overlay().click();
    expect(panel().getAttribute("data-state")).toBe("closed");
  });

  it("does NOT close when the panel (inside the overlay) is clicked", () => {
    trigger().click();
    panel().click();
    expect(panel().getAttribute("data-state")).toBe("open");
  });

  it("traps Tab focus within the panel", () => {
    trigger().click();
    document.getElementById("close")?.focus(); // last focusable
    keyboardPress(document.activeElement as HTMLElement, "Tab");
    expect(document.activeElement).toBe(document.getElementById("inside")); // first
  });

  it("takes a Tab that does not wrap and moves to the next focusable itself", () => {
    trigger().click();
    const inside = document.getElementById("inside") as HTMLElement;
    inside.focus();
    const tab = keyEvent("Tab");
    keyboardPress(inside, tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(document.getElementById("close"));
  });

  it("marks background siblings inert while open and restores them on close", () => {
    const background = document.getElementById("background") as HTMLElement;
    trigger().click();
    expect(background.inert).toBe(true);
    keyboardPress(document.activeElement as HTMLElement, "Escape");
    expect(background.inert).toBe(false);
  });

  it("restores scroll and background when disconnected while open", async () => {
    const background = document.getElementById("background") as HTMLElement;
    const root = document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement;
    trigger().click();
    expect(document.body.style.overflow).toBe("hidden");
    const controller = application.getControllerForElementAndIdentifier(root, "stimeo--drawer");
    controller?.disconnect();
    await flushMicrotasks();
    expect(document.body.style.overflow).toBe("");
    expect(background.inert).toBe(false);
  });

  it("keeps the drawer's open state when Escape is pressed after disconnect", () => {
    const root = document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement;
    trigger().click();
    const controller = application.getControllerForElementAndIdentifier(root, "stimeo--drawer");
    controller?.disconnect();
    keyboardPress(document.activeElement as HTMLElement, "Escape");
    expect(panel().getAttribute("data-state")).toBe("open");
  });

  it("ends the modal when closing starts and hides the inert panel when the close transition ends", () => {
    // Force a non-zero transition so `hidden` defers to transitionend.
    vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
    const background = document.getElementById("background") as HTMLElement;
    trigger().focus();
    trigger().click();
    expect(background.inert).toBe(true);

    document.getElementById("close")?.click(); // start closing (transition pending)
    // The modal is over at once: the page is operable again and focus is back.
    expect(panel().getAttribute("data-state")).toBe("closed");
    expect(background.inert).toBe(false);
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(trigger());
    // The exit is presentation only: still rendered, and out of reach.
    expect(panel().hidden).toBe(false);
    expect(overlay().hidden).toBe(false);
    expect(panel().hasAttribute("inert")).toBe(true);
    expect(overlay().hasAttribute("inert")).toBe(true);

    dispatchPanelTransition(panel(), "transitionend", "transform");
    expect(panel().hidden).toBe(true);
    expect(overlay().hidden).toBe(true);
    expect(panel().hasAttribute("inert")).toBe(false);
    expect(overlay().hasAttribute("inert")).toBe(false);
  });

  it("waits for every transition property and safely completes when the longest is cancelled", () => {
    vi.spyOn(window, "getComputedStyle").mockReturnValue(
      transitionStyle("opacity, transform", "100ms, 200ms", "0ms, 100ms"),
    );
    trigger().focus();
    trigger().click();
    document.getElementById("close")?.click();

    dispatchPanelTransition(panel(), "transitionend", "opacity");
    expect(panel().hidden).toBe(false);
    expect(panel().hasAttribute("inert")).toBe(true);
    dispatchPanelTransition(panel(), "transitioncancel", "transform");
    expect(panel().hidden).toBe(true);
    expect(panel().hasAttribute("inert")).toBe(false);
  });

  it("reopening during the close transition cancels the pending hide", () => {
    // open -> close (transition pending) -> reopen: the stale transitionend
    // listener must be dropped, or the old close would hide the freshly reopened
    // panel when the exit transition finally ends.
    vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
    trigger().focus();
    trigger().click();
    document.getElementById("close")?.click(); // close -> pending hide
    expect(panel().hidden).toBe(false); // mid-transition
    expect(panel().hasAttribute("inert")).toBe(true);
    trigger().click(); // reopen cancels the pending hide
    expect(panel().getAttribute("data-state")).toBe("open");
    expect(panel().hasAttribute("inert")).toBe(false);
    expect(overlay().hasAttribute("inert")).toBe(false);
    dispatchPanelTransition(panel(), "transitionend", "transform");
    expect(panel().hidden).toBe(false); // still open, not hidden by the stale close
    expect(document.body.style.overflow).toBe("hidden"); // a modal again
  });

  it("ignores the previous phase's terminal event after reopening and closing again", () => {
    // open -> close -> reopen -> close. The first close's `transitioncancel` is
    // queued before the reopen but can be dispatched after the second close armed
    // its own wait; settling on it would hide the panel while it is still sliding out.
    vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
    let animations: Animation[] = [];
    Object.defineProperty(panel(), "getAnimations", {
      configurable: true,
      value: () => animations,
    });
    trigger().focus();
    trigger().click();
    document.getElementById("close")?.click(); // first close -> pending hide
    trigger().click(); // reopen drops it
    animations = [runningTransition("transform")];
    document.getElementById("close")?.click(); // second close arms its own wait

    dispatchPanelTransition(panel(), "transitioncancel", "transform"); // stale, first close
    expect(panel().hidden).toBe(false);
    expect(panel().hasAttribute("inert")).toBe(true);

    animations = [];
    dispatchPanelTransition(panel(), "transitionend", "transform");
    expect(panel().hidden).toBe(true);
    expect(panel().hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });

  it("disconnecting during the close transition drops the pending hide and gives the inert back", () => {
    // Turbo can tear the controller down while the exit transition is running: the
    // panel and overlay must not stay inert with nobody left to give that back, and
    // the pending transitionend listener must go too (markup is left to Turbo, so no
    // late mutation).
    vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
    const root = document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement;
    trigger().click();
    document.getElementById("close")?.click(); // close -> pending hide
    expect(panel().hasAttribute("inert")).toBe(true);
    expect(overlay().hasAttribute("inert")).toBe(true);
    const controller = application.getControllerForElementAndIdentifier(root, "stimeo--drawer");
    controller?.disconnect();
    expect(panel().hasAttribute("inert")).toBe(false);
    expect(overlay().hasAttribute("inert")).toBe(false);
    dispatchPanelTransition(panel(), "transitionend", "transform");
    expect(panel().hidden).toBe(false); // no late hide after teardown
  });

  it("finishes modal cleanup when a closing panel target is replaced", async () => {
    vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
    vi.useFakeTimers();
    const background = document.getElementById("background") as HTMLElement;
    trigger().focus();
    trigger().click();
    document.getElementById("close")?.click();
    const oldPanel = panel();
    const replacement = oldPanel.cloneNode(true) as HTMLElement;
    oldPanel.replaceWith(replacement);
    await vi.advanceTimersByTimeAsync(0);

    expect(panel()).toBe(replacement);
    expect(replacement.getAttribute("data-state")).toBe("closed");
    expect(replacement.hidden).toBe(true);
    expect(overlay().hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
    expect(background.inert).toBe(false);
    expect(document.activeElement).toBe(trigger());

    vi.advanceTimersByTime(250);
    expect(replacement.hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
  });

  it("rebinds the modal lifecycle to an open replacement panel", async () => {
    const background = document.getElementById("background") as HTMLElement;
    trigger().focus();
    trigger().click();
    const oldPanel = panel();
    const replacement = oldPanel.cloneNode(true) as HTMLElement;
    oldPanel.replaceWith(replacement);
    await tick();

    expect(panel()).toBe(replacement);
    expect(replacement.getAttribute("data-state")).toBe("open");
    expect(replacement.hidden).toBe(false);
    expect(overlay().hidden).toBe(false);
    expect(document.body.style.overflow).toBe("hidden");
    expect(background.inert).toBe(true);
    expect(document.activeElement).toBe(replacement.querySelector("#inside"));
  });

  it("keeps the open state and modal lifecycle when a closed panel copy replaces the first panel", async () => {
    trigger().focus();
    trigger().click();
    const events: string[] = [];
    const root = trigger().parentElement as HTMLElement;
    root.addEventListener("stimeo--drawer:open", () => events.push("open"));
    root.addEventListener("stimeo--drawer:close", () => events.push("close"));
    const original = panel();
    const replacement = original.cloneNode(true) as HTMLElement;
    replacement.setAttribute("data-state", "closed");
    replacement.hidden = true;

    original.replaceWith(replacement);
    await tick();

    expect(panel()).toBe(replacement);
    expect(replacement.getAttribute("data-state")).toBe("open");
    expect(replacement.hidden).toBe(false);
    expect(overlay().getAttribute("data-state")).toBe("open");
    expect(overlay().hidden).toBe(false);
    expect(drawerController().openValue).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
    expect((document.getElementById("background") as HTMLElement).inert).toBe(true);
    expect(document.activeElement).toBe(replacement.querySelector("#inside"));
    expect(events).toEqual([]);

    keyboardPress(document.activeElement as HTMLElement, "Escape");
    expect(document.activeElement).toBe(trigger());
    expect(events).toEqual(["close"]);
  });

  it("keeps the open state when open runs in the same task as a closed panel replacement", async () => {
    trigger().focus();
    trigger().click();
    const events: string[] = [];
    const root = trigger().parentElement as HTMLElement;
    root.addEventListener("stimeo--drawer:open", () => events.push("open"));
    root.addEventListener("stimeo--drawer:close", () => events.push("close"));
    const original = panel();
    const replacement = original.cloneNode(true) as HTMLElement;
    replacement.setAttribute("data-state", "closed");
    replacement.hidden = true;

    original.replaceWith(replacement);
    drawerController().open();
    expect(replacement.hidden).toBe(false);
    expect(document.activeElement).toBe(replacement.querySelector("#inside"));
    await tick();

    expect(replacement.getAttribute("data-state")).toBe("open");
    expect(replacement.hidden).toBe(false);
    expect(drawerController().openValue).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
    expect(events).toEqual([]);
  });

  it.each(["settled", "same task"])(
    "keeps the adopted panel shown through its exit when close follows a %s replacement",
    async (timing) => {
      trigger().focus();
      drawerController().open();
      const current = panel();
      const successor = current.cloneNode(true) as HTMLElement;
      successor.setAttribute("data-state", "closed");
      successor.hidden = true;
      current.replaceWith(successor);
      if (timing === "settled") await tick();
      vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
      vi.useFakeTimers();
      const frames: Array<HTMLElement["hidden"]> = [];
      overlay().parentElement?.addEventListener("stimeo--drawer:close", () => {
        frames.push(successor.hidden);
      });

      drawerController().close();
      expect(frames).toEqual([false]);
      expect(successor.hidden).toBe(false);
      expect(successor.hasAttribute("inert")).toBe(true);
      expect(document.body.style.overflow).toBe("");
      expect(document.activeElement).toBe(trigger());
      vi.advanceTimersByTime(250);
      expect(successor.hidden).toBe(true);
      expect(successor.hasAttribute("inert")).toBe(false);
    },
  );

  it("keeps the open modal through an empty panel interval and adopts its first replacement", async () => {
    trigger().focus();
    trigger().click();
    const events: string[] = [];
    const root = trigger().parentElement as HTMLElement;
    root.addEventListener("stimeo--drawer:open", () => events.push("open"));
    root.addEventListener("stimeo--drawer:close", () => events.push("close"));
    const upper = openUpperModal();
    const original = panel();
    const replacement = original.cloneNode(true) as HTMLElement;
    replacement.setAttribute("data-state", "closed");
    replacement.hidden = true;

    original.remove();
    await tick();
    drawerController().open();

    expect(overlay().getAttribute("data-state")).toBe("open");
    expect(overlay().hidden).toBe(false);
    expect(upper.operable()).toBe(true);
    expect((document.getElementById("background") as HTMLElement).inert).toBe(true);

    keyboardPress(upper.first, "Escape");
    expect(upper.escapes()).toBe(1);
    expect(document.activeElement).toBe(overlay());
    expect(document.body.style.overflow).toBe("hidden");
    expect((document.getElementById("background") as HTMLElement).inert).toBe(true);

    overlay().append(replacement);
    await tick();

    expect(replacement.getAttribute("data-state")).toBe("open");
    expect(replacement.hidden).toBe(false);
    expect(overlay().getAttribute("data-state")).toBe("open");
    expect(overlay().hidden).toBe(false);
    expect(drawerController().openValue).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
    expect(document.activeElement).toBe(replacement.querySelector("#inside"));
    expect(events).toEqual([]);

    keyboardPress(document.activeElement as HTMLElement, "Escape");
    expect(panel().hidden).toBe(true);
    expect(document.activeElement).toBe(trigger());
    expect(document.body.style.overflow).toBe("");
    expect((document.getElementById("background") as HTMLElement).inert).toBe(false);
    expect(events).toEqual(["close"]);
  });

  it("keeps the open modal state while the panel is absent and closes without a panel", async () => {
    const background = document.getElementById("background") as HTMLElement;
    trigger().focus();
    trigger().click();
    expect(document.body.style.overflow).toBe("hidden");

    panel().remove();
    await tick();

    expect(overlay().getAttribute("data-state")).toBe("open");
    expect(overlay().hidden).toBe(false);
    expect(drawerController().openValue).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
    expect(background.inert).toBe(true);

    drawerController().close();

    expect(overlay().getAttribute("data-state")).toBe("closed");
    expect(overlay().hidden).toBe(true);
    expect(drawerController().openValue).toBe(false);
    expect(document.body.style.overflow).toBe("");
    expect(background.inert).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });

  it("keeps the overlay open together with a panel removed while open", async () => {
    trigger().click();
    expect(overlay().getAttribute("data-state")).toBe("open");

    panel().remove();
    await tick();

    expect(overlay().getAttribute("data-state")).toBe("open");
    expect(overlay().hidden).toBe(false);
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("reopens the controller state on a panel that returns", async () => {
    trigger().click();
    const removed = panel();
    removed.remove();
    await tick();

    overlay().append(removed);
    await tick();

    expect(panel()).toBe(removed);
    expect(removed.getAttribute("data-state")).toBe("open");
    expect(removed.hidden).toBe(false);
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("drops the close-transition wait when the closing panel is removed", async () => {
    vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
    vi.useFakeTimers();
    trigger().click();
    document.getElementById("close")?.click(); // exit transition pending
    const closing = panel();
    const cover = overlay();
    const released = vi.spyOn(closing, "removeEventListener");
    expect(cover.hidden).toBe(false);
    expect(cover.hasAttribute("inert")).toBe(true);
    cover.setAttribute("data-state", "open");

    closing.remove();
    await vi.advanceTimersByTimeAsync(0);

    expect(released.mock.calls.map(([type]) => type)).toEqual(
      expect.arrayContaining(["transitionend", "transitioncancel"]),
    );
    expect(vi.getTimerCount()).toBe(0);
    expect(cover.getAttribute("data-state")).toBe("closed");
    expect(cover.hidden).toBe(true);
    expect(cover.hasAttribute("inert")).toBe(false);
    expect(closing.hasAttribute("inert")).toBe(false);
  });

  it("moves the modal boundary and focus to the remaining overlay after a panel leaves", async () => {
    const cover = overlay();
    const fallback = document.createElement("button");
    fallback.type = "button";
    fallback.textContent = "Fallback";
    cover.append(fallback);
    trigger().focus();
    drawerController().open();
    expect(fallback.inert).toBe(true);

    panel().remove();
    await tick();

    expect(fallback.inert).toBe(false);
    expect(document.activeElement).toBe(fallback);
    expect(cover.hidden).toBe(false);
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("does not open when neither a panel nor an overlay remains", async () => {
    const drawer = drawerController();
    overlay().remove();
    await tick();
    trigger().focus();
    const events = captureStateEvents("stimeo--drawer");
    try {
      drawer.open();

      expect(drawer.openValue).toBe(false);
      expect(events.names()).toEqual([]);
      expect(document.body.style.overflow).toBe("");
      expect(document.activeElement).toBe(trigger());
    } finally {
      events.stop();
    }
  });

  it("adopts a panel installed by an open listener before focusing it", () => {
    const drawer = drawerController();
    const previous = panel();
    const successor = previous.cloneNode(true) as HTMLElement;
    drawer.element.addEventListener("stimeo--drawer:open", () => previous.replaceWith(successor), {
      once: true,
    });

    drawer.open();

    expect(successor.getAttribute("data-state")).toBe("open");
    expect(successor.hidden).toBe(false);
    expect(document.activeElement).toBe(successor.querySelector("#inside"));
  });

  it("releases the modal if a replacement's initial focus closes the drawer", () => {
    const drawer = drawerController();
    const previous = panel();
    const successor = previous.cloneNode(true) as HTMLElement;
    successor.querySelector("#inside")?.addEventListener("focus", () => drawer.close(), {
      once: true,
    });
    drawer.element.addEventListener("stimeo--drawer:open", () => previous.replaceWith(successor), {
      once: true,
    });
    trigger().focus();

    drawer.open();

    expect(successor.hidden).toBe(true);
    expect(overlay().hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
    expect(document.getElementById("background")?.inert).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });

  it("reports one close when focusing a replacement while closing causes a close", () => {
    const drawer = drawerController();
    drawer.open();
    const previous = panel();
    const successor = previous.cloneNode(true) as HTMLElement;
    previous.before(successor);
    successor.querySelector("#inside")?.addEventListener("focus", () => drawer.close(), {
      once: true,
    });
    const events = captureStateEvents("stimeo--drawer", ["close"]);
    try {
      drawer.close();

      expect(events.names()).toEqual(["close"]);
      expect(successor.hidden).toBe(true);
    } finally {
      events.stop();
    }
  });

  it("cancels the exit wait if a close listener starts another exit and removes the panel", () => {
    vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
    vi.useFakeTimers();
    const drawer = drawerController();
    drawer.open();
    const leaving = panel();
    const restart = () => {
      drawer.element.removeEventListener("stimeo--drawer:close", restart);
      drawer.open();
      drawer.close();
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      leaving.remove();
    };
    drawer.element.addEventListener("stimeo--drawer:close", restart);

    drawer.close();

    expect(vi.getTimerCount()).toBe(0);
    expect(overlay().hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
  });

  it("adopts the first panel in the same task while keeping only that panel open", () => {
    const drawer = drawerController();
    drawer.open();
    const previous = panel();
    const successor = previous.cloneNode(true) as HTMLElement;
    successor.setAttribute("data-state", "closed");
    successor.hidden = true;
    previous.before(successor);

    drawer.open();

    expect(previous.getAttribute("data-state")).toBe("closed");
    expect(previous.hidden).toBe(true);
    expect(successor.getAttribute("data-state")).toBe("open");
    expect(successor.hidden).toBe(false);
  });

  it("uses a newly present visible panel for Tab before target callbacks run", async () => {
    const previous = panel();
    const cover = overlay();
    const outsidePanel = document.createElement("button");
    outsidePanel.type = "button";
    outsidePanel.textContent = "Overlay control";
    cover.append(outsidePanel);
    previous.remove();
    await tick();
    drawerController().open();
    expect(document.activeElement).toBe(outsidePanel);

    previous.hidden = false;
    cover.prepend(previous);
    const first = previous.querySelector<HTMLButtonElement>("#inside");
    const last = previous.querySelector<HTMLButtonElement>("#close");
    if (!first || !last) throw new Error("Missing drawer fixture buttons");

    const event = keyboardPress(last, "Tab");
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
  });

  it("keeps the drawer root usable when both open surfaces leave", async () => {
    const opener = trigger();
    const background = document.getElementById("background") as HTMLElement;
    opener.focus();
    drawerController().open();
    expect(opener.inert).toBe(true);
    overlay().remove();
    await tick();

    expect(opener.inert).toBe(false);
    expect(background.inert).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
    expect(keyboardPress(opener, "Escape").defaultPrevented).toBe(true);
    expect(background.inert).toBe(false);
    expect(document.body.style.overflow).toBe("");
  });

  it("reopens at the overlay while waiting for a replacement panel", async () => {
    trigger().focus();
    const previous = panel();
    previous.remove();
    await tick();

    drawerController().open();
    expect(overlay().getAttribute("data-state")).toBe("open");
    expect(overlay().hidden).toBe(false);
    expect(document.activeElement).toBe(overlay());
    overlay().append(previous);
    await tick();

    expect(previous.hidden).toBe(false);
    expect(document.activeElement).toBe(previous.querySelector("#inside"));
    drawerController().close();
    expect(document.activeElement).toBe(trigger());
  });

  it("keeps the controller closed when an open copy replaces a closing panel", async () => {
    vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
    vi.useFakeTimers();
    const background = document.getElementById("background") as HTMLElement;
    trigger().focus();
    trigger().click();
    document.getElementById("close")?.click(); // exit transition pending
    const closing = panel();
    const cover = overlay();
    cover.setAttribute("data-state", "open");
    const replacement = closing.cloneNode(true) as HTMLElement;
    replacement.setAttribute("data-state", "open");
    closing.before(replacement);
    closing.remove();
    await vi.advanceTimersByTimeAsync(0);
    expect(panel()).toBe(replacement);
    expect(replacement.getAttribute("data-state")).toBe("closed");
    expect(replacement.hidden).toBe(true);
    expect(cover.getAttribute("data-state")).toBe("closed");
    expect(cover.hidden).toBe(true);
    closing.hidden = false;

    vi.advanceTimersByTime(250);

    expect(closing.hidden).toBe(false);
    expect(cover.hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
    expect(background.inert).toBe(false);
  });

  it("keeps a replacement closed when it arrives open into a closed drawer", async () => {
    expect(overlay().getAttribute("data-state")).toBe("closed");
    const replacement = panel().cloneNode(true) as HTMLElement;
    replacement.setAttribute("data-state", "open");
    replacement.hidden = false;

    panel().replaceWith(replacement);
    await tick();

    expect(panel()).toBe(replacement);
    expect(replacement.getAttribute("data-state")).toBe("closed");
    expect(replacement.hidden).toBe(true);
    expect(overlay().getAttribute("data-state")).toBe("closed");
    expect(overlay().hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
  });

  it("keeps an open drawer when a closed copy replaces its panel in one task", async () => {
    trigger().click();
    const open = panel();
    const cover = overlay();
    cover.setAttribute("data-state", "closed");
    cover.hidden = true;
    const replacement = open.cloneNode(true) as HTMLElement;
    replacement.setAttribute("data-state", "closed");
    replacement.hidden = true;

    open.before(replacement);
    open.remove();
    await tick();

    expect(panel()).toBe(replacement);
    expect(replacement.getAttribute("data-state")).toBe("open");
    expect(replacement.hidden).toBe(false);
    expect(overlay().getAttribute("data-state")).toBe("open");
    expect(overlay().hidden).toBe(false);
    expect(document.body.style.overflow).toBe("hidden");
  });

  it.each(TARGET_SWAPS)(
    "keeps a modal opened over it on top when its open panel is replaced %s",
    async (_, swap) => {
      trigger().focus();
      trigger().click();
      const upper = openUpperModal();
      const successor = panel().cloneNode(true) as HTMLElement;
      await swap(panel(), successor);

      expectUpperModalOnTop(upper, successor);
      expect(successor.getAttribute("data-state")).toBe("open");
      expect(overlay().hidden).toBe(false);
      keyboardPress(document.activeElement as HTMLElement, "Escape");
      expect(successor.hidden).toBe(true);
      expect(document.activeElement).toBe(trigger());
    },
  );

  it("keeps an open drawer and its modal side effects through turbo:before-cache", () => {
    const background = document.getElementById("background") as HTMLElement;
    trigger().click();
    expect(background.inert).toBe(true);

    document.dispatchEvent(new Event("turbo:before-cache"));

    expect(document.body.style.overflow).toBe("hidden");
    expect(background.inert).toBe(true);
    expect(panel().getAttribute("data-state")).toBe("open");
    keyboardPress(document.activeElement as HTMLElement, "Escape");
    expect(panel().getAttribute("data-state")).not.toBe("open");
  });

  describe("a copy of the page Turbo restores", () => {
    const restore = async (): Promise<void> => {
      application = await restoreFromCache(application, (restored) =>
        restored.register("stimeo--drawer", DrawerController),
      );
    };
    const root = () =>
      document.querySelector<HTMLElement>("[data-controller='stimeo--drawer']") as HTMLElement;

    it("shows a drawer that was open closed, with the page operable and nothing reported", async () => {
      trigger().click();
      expect(panel().getAttribute("data-state")).toBe("open");
      const events = captureStateEvents("stimeo--drawer");

      await restore();

      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(panel().hidden).toBe(true);
      expect(overlay().getAttribute("data-state")).toBe("closed");
      expect(overlay().hidden).toBe(true);
      expect(root().getAttribute("data-stimeo--drawer-open-value")).toBe("false");
      expect(document.querySelectorAll("[inert]")).toHaveLength(0);
      expect(document.body.style.overflow).toBe("");
      expect(events.seen).toEqual([]);
      events.stop();

      trigger().click();
      expect(panel().getAttribute("data-state")).toBe("open");
      expect(document.body.style.overflow).toBe("hidden");
      keyboardPress(document.activeElement as HTMLElement, "Escape");
      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(document.body.style.overflow).toBe("");
    });

    it("shows a drawer the server rendered open closed once restored", async () => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = markup().replace(
        'data-controller="stimeo--drawer"',
        'data-controller="stimeo--drawer" data-stimeo--drawer-open-value="true"',
      );
      application = Application.start();
      application.register("stimeo--drawer", DrawerController);
      await tick();
      expect(panel().getAttribute("data-state")).toBe("open");

      await restore();

      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(document.body.style.overflow).toBe("");
    });

    /** Renders the drawer with its panel and overlay written open, as a server may. */
    const startAuthoredOpen = async (): Promise<void> => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = markup()
        .replace('data-state="closed" hidden', 'data-state="open"')
        .replace(
          'data-action="click->stimeo--drawer#closeOnBackdrop">',
          'data-action="click->stimeo--drawer#closeOnBackdrop" data-state="open">',
        );
      application = Application.start();
      application.register("stimeo--drawer", DrawerController);
      await tick();
    };

    it("shows a drawer whose panel the server wrote open closed once restored, silently", async () => {
      await startAuthoredOpen();
      expect(panel().getAttribute("data-state")).toBe("open");
      expect(document.body.style.overflow).toBe("hidden");
      const events = captureStateEvents("stimeo--drawer");

      await restore();

      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(panel().hidden).toBe(true);
      expect(overlay().getAttribute("data-state")).toBe("closed");
      expect(overlay().hidden).toBe(true);
      expect(root().getAttribute("data-stimeo--drawer-open-value")).toBe("false");
      expect(document.querySelectorAll("[inert]")).toHaveLength(0);
      expect(document.body.style.overflow).toBe("");
      expect(events.seen).toEqual([]);
      events.stop();

      trigger().click();
      expect(panel().getAttribute("data-state")).toBe("open");
      keyboardPress(document.activeElement as HTMLElement, "Escape");
      expect(panel().getAttribute("data-state")).toBe("closed");
    });

    it("shows a drawer the server wrote open closed in a copy taken after it disconnected", async () => {
      await startAuthoredOpen();
      disconnectAndStopApplication(application);
      expect(panel().getAttribute("data-state")).toBe("open");

      await restore();

      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(document.body.style.overflow).toBe("");
    });

    it("shows a drawer the server wrote open closed once restored after a morph dropped its mark", async () => {
      await startAuthoredOpen();
      const mark = root()
        .getAttributeNames()
        .filter((name) => name.endsWith("-lived"));
      expect(mark).toEqual(["data-stimeo--drawer-lived"]);
      // A Turbo morph keeps only the attributes the server sent.
      root().removeAttribute("data-stimeo--drawer-lived");
      root().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await flushMicrotasks();
      expect(panel().getAttribute("data-state")).toBe("open");

      await restore();

      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(document.body.style.overflow).toBe("");
    });

    it("stops writing its mark back after a morph once disconnected, and keeps it", async () => {
      const instance = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--drawer",
      ) as DrawerController;
      instance.disconnect();
      expect(root().hasAttribute("data-stimeo--drawer-lived")).toBe(true);

      root().removeAttribute("data-stimeo--drawer-lived");
      root().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await flushMicrotasks();

      expect(root().hasAttribute("data-stimeo--drawer-lived")).toBe(false);
    });

    it("keeps a drawer the server wrote open open when its element moves within the page", async () => {
      await startAuthoredOpen();
      const instance = application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--drawer",
      ) as DrawerController;

      instance.disconnect();
      instance.connect();

      expect(panel().getAttribute("data-state")).toBe("open");
      expect(document.body.style.overflow).toBe("hidden");
      expect((document.getElementById("background") as HTMLElement).inert).toBe(true);
    });

    it("keeps a closed drawer closed", async () => {
      trigger().click();
      keyboardPress(document.activeElement as HTMLElement, "Escape");

      await restore();

      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(panel().hidden).toBe(true);
    });
  });

  it("stays open, trap included, when its element moves within the page", () => {
    trigger().click();
    const instance = application.getControllerForElementAndIdentifier(
      document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement,
      "stimeo--drawer",
    ) as DrawerController;

    instance.disconnect();
    instance.connect();

    expect(panel().getAttribute("data-state")).toBe("open");
    expect(document.body.style.overflow).toBe("hidden");
    expect((document.getElementById("background") as HTMLElement).inert).toBe(true);
  });

  it("has no machine-detectable a11y violations while open", async () => {
    trigger().click();
    await expectNoA11yViolations(document.body);
  });

  it("announces the dialog role, name, and modal state when open", async () => {
    trigger().click();
    const phrases = await captureSpeech({ container: panel(), steps: 1 });
    expect(phrases).toEqual(["dialog, Settings, modal", "heading, Settings, level 2"]);
  });

  // --- State events ---

  describe("state events", () => {
    let capture: ReturnType<typeof captureStateEvents>;

    const root = () => document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement;
    const controller = () => {
      const instance = application.getControllerForElementAndIdentifier(root(), "stimeo--drawer");
      if (!(instance instanceof DrawerController)) throw new Error("drawer controller not found");
      return instance;
    };

    beforeEach(() => {
      capture = captureStateEvents("stimeo--drawer");
    });

    afterEach(() => {
      capture.stop();
    });

    it("reports a trigger click as user, as soon as data-state is written", () => {
      const states: string[] = [];
      root().addEventListener("stimeo--drawer:open", () => {
        states.push(`${panel().getAttribute("data-state")} ${panel().hidden}`);
      });

      trigger().click();

      expect(capture.names()).toEqual(["open"]);
      expect(capture.reasons()).toEqual(["user"]);
      expect(states).toEqual(["open false"]);
      expect(capture.seen[0]?.bubbles).toBe(true);
      expect(capture.seen[0]?.cancelable).toBe(false);
    });

    it("reports a backdrop click as outside and Escape as escape", () => {
      trigger().click();
      capture.clear();
      overlay().click();

      expect(capture.names()).toEqual(["close"]);
      expect(capture.reasons()).toEqual(["outside"]);

      trigger().click();
      capture.clear();
      keyboardPress(document.activeElement as HTMLElement, "Escape");

      expect(capture.reasons()).toEqual(["escape"]);
    });

    it("stays silent for an idempotent call in either direction", () => {
      controller().close();
      expect(capture.seen).toEqual([]);

      controller().open();
      capture.clear();
      controller().open();

      expect(capture.seen).toEqual([]);
    });

    it("stays silent while connect restores an authored-open drawer", async () => {
      disconnectAndStopApplication(application);
      const fresh = captureStateEvents("stimeo--drawer");
      document.body.innerHTML = markup().replace('data-state="closed" hidden', 'data-state="open"');
      application = Application.start();
      application.register("stimeo--drawer", DrawerController);
      await tick();

      expect(panel().getAttribute("data-state")).toBe("open");
      expect(fresh.seen).toEqual([]);
      fresh.stop();
    });

    it("stays silent while a removed panel target is reconciled away", async () => {
      trigger().click();
      capture.clear();

      panel().remove();
      await tick();

      expect(capture.seen).toEqual([]);
    });
  });

  // --- Re-entry from a subscriber ---

  describe("re-entry from a subscriber", () => {
    const root = () => document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement;
    const controller = () => {
      const instance = application.getControllerForElementAndIdentifier(root(), "stimeo--drawer");
      if (!(instance instanceof DrawerController)) throw new Error("drawer controller not found");
      return instance;
    };

    it("drops the modal side effects when the open handler closes it again", () => {
      root().addEventListener("stimeo--drawer:open", () => controller().close());

      controller().open();

      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(document.body.style.overflow).toBe("");
    });

    it("keeps the drawer on screen when the close handler reopens it", () => {
      controller().open();
      root().addEventListener("stimeo--drawer:close", () => controller().open());

      controller().close();

      expect(panel().getAttribute("data-state")).toBe("open");
      // The deferred hide belongs to the close that was overtaken; applying it
      // would hide a drawer whose state says it is open.
      expect(panel().hidden).toBe(false);
      // Nor does that close end the modal the handler opened again.
      expect(document.body.style.overflow).toBe("hidden");
      expect((document.getElementById("background") as HTMLElement).inert).toBe(true);
    });

    it("releases the modal and schedules no hide when the close handler disconnects it", async () => {
      vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
      vi.useFakeTimers();
      const instance = controller();
      instance.open();
      const leaving = panel();
      const focused = leaving.querySelector("#inside") as HTMLElement;
      expect(document.activeElement).toBe(focused);
      expect(document.body.style.overflow).toBe("hidden");
      root().addEventListener("stimeo--drawer:close", () => instance.disconnect());

      instance.close();
      await flushMicrotasks();
      expect(document.body.style.overflow).toBe("");
      expect((document.getElementById("background") as HTMLElement).inert).toBe(false);
      expect(document.activeElement).toBe(focused);
      expect(keyboardPress(focused, "Tab").defaultPrevented).toBe(false);
      expect(leaving.hidden).toBe(false);
      vi.advanceTimersByTime(250);
      expect(leaving.hidden).toBe(false);
      const remaining = leaving.cloneNode(true) as HTMLElement;
      for (const node of Array.from(remaining.querySelectorAll<HTMLElement>("[id]"))) {
        node.removeAttribute("id");
      }
      remaining.removeAttribute("data-placement");
      remaining.setAttribute("data-state", "open");
      remaining.hidden = false;
      leaving.after(remaining);

      leaving.remove();
      instance.panelTargetDisconnected(leaving);

      expect(remaining.hasAttribute("data-placement")).toBe(false);
      expect(document.body.style.overflow).toBe("");
      expect((document.getElementById("background") as HTMLElement).inert).toBe(false);
    });

    it("does not activate the trap when an open subscriber disconnects before focus moves", () => {
      const instance = controller();
      root().addEventListener("stimeo--drawer:open", () => instance.disconnect(), { once: true });
      instance.open();
      const dismissal = keyboardPress(document.body, "Escape");
      expect(dismissal.defaultPrevented).toBe(false);
      expect(document.body.style.overflow).toBe("");
      const leaving = panel();
      const remaining = leaving.cloneNode(true) as HTMLElement;
      for (const node of Array.from(remaining.querySelectorAll<HTMLElement>("[id]"))) {
        node.removeAttribute("id");
      }
      remaining.removeAttribute("data-placement");
      remaining.setAttribute("data-state", "open");
      remaining.hidden = false;
      leaving.after(remaining);

      leaving.remove();
      instance.panelTargetDisconnected(leaving);

      expect(document.body.style.overflow).toBe("");
      expect((document.getElementById("background") as HTMLElement).inert).toBe(false);
      expect(remaining.hasAttribute("data-placement")).toBe(false);
      expect(remaining.getAttribute("data-state")).toBe("open");
    });
  });

  // --- Declared actions after disconnect ---

  describe("declared actions after disconnect", () => {
    let capture: ReturnType<typeof captureStateEvents>;

    const root = () => document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement;
    const controller = () => {
      const instance = application.getControllerForElementAndIdentifier(root(), "stimeo--drawer");
      if (!(instance instanceof DrawerController)) throw new Error("drawer controller not found");
      return instance;
    };
    /** The open state as the panel and the overlay carry it, then the `open` Value. */
    const shown = (instance: DrawerController) => [
      panel().getAttribute("data-state"),
      panel().hidden,
      overlay().getAttribute("data-state"),
      overlay().hidden,
      instance.openValue,
    ];
    /**
     * Whether the modal side effects are held: the scroll lock and the background `inert`,
     * read first, then the Tab trap (a Tab from outside the panel is pulled inside) and the
     * Escape layer (an Escape is consumed).
     */
    const modalEffects = () => {
      const scrollLocked = document.body.style.overflow === "hidden";
      const backgroundInert = (document.getElementById("background") as HTMLElement).inert;
      trigger().focus();
      const tab = keyEvent("Tab");
      keyboardPress(document.activeElement as HTMLElement, tab);
      const esc = keyEvent("Escape");
      keyboardPress(document.activeElement as HTMLElement, esc);
      return {
        scrollLocked,
        backgroundInert,
        tabTrapped: tab.defaultPrevented,
        escapeClaimed: esc.defaultPrevented,
      };
    };
    const released = {
      scrollLocked: false,
      backgroundInert: false,
      tabTrapped: false,
      escapeClaimed: false,
    };

    beforeEach(() => {
      capture = captureStateEvents("stimeo--drawer");
    });

    afterEach(() => {
      capture.stop();
    });

    it("acquires nothing from an open on a closed drawer, and acts once connected", () => {
      const instance = controller();
      instance.disconnect();
      capture.clear();

      for (const call of [() => instance.open(), () => trigger().click()]) {
        call();
        expect(shown(instance)).toEqual(["closed", true, "closed", true, false]);
      }
      expect(modalEffects()).toEqual(released);
      expect(capture.seen).toEqual([]);

      // Positive control: the same call acts on the same instance once it is connected.
      instance.connect();
      instance.open();
      expect(shown(instance)).toEqual(["open", false, "open", false, true]);
      expect(capture.names()).toEqual(["open"]);
      expect(document.body.style.overflow).toBe("hidden");
    });

    it("leaves a drawer that was open at disconnect as it is on a close or a backdrop click", async () => {
      trigger().click();
      const instance = controller();
      instance.disconnect();
      await flushMicrotasks();
      capture.clear();

      for (const call of [
        () => instance.close(),
        () => document.getElementById("close")?.click(),
        () => overlay().click(),
      ]) {
        call();
        expect(shown(instance)).toEqual(["open", false, "open", false, true]);
      }
      expect(modalEffects()).toEqual(released);
      expect(capture.seen).toEqual([]);

      // Positive control: once connected (which reopens the drawer its DOM shows open), the
      // same backdrop click closes it.
      instance.connect();
      overlay().click();
      expect(shown(instance)).toEqual(["closed", true, "closed", true, false]);
      expect(capture.names()).toEqual(["close"]);
    });

    it.each([
      ["close()", (instance: DrawerController) => instance.close()],
      ["a backdrop click", () => overlay().click()],
    ] as const)("keeps a nested dialog open on %s after disconnect", async (_, act) => {
      const instance = controller();
      trigger().click();
      instance.disconnect();
      await flushMicrotasks();
      expect(document.body.style.overflow).toBe("");
      panel().insertAdjacentHTML("beforeend", INNER_DIALOG);
      application.register("stimeo--dialog", DialogController);
      await tick();
      const dialogEvents = captureStateEvents("stimeo--dialog", ["open", "close"], panel());
      askToOpen();
      expect(dialogEvents.names()).toEqual(["open"]);
      dialogEvents.clear();
      capture.clear();

      act(instance);

      expect(capture.seen).toEqual([]);
      expect(dialogEvents.seen).toEqual([]);
      expect(shown(instance)).toEqual(["open", false, "open", false, true]);
      expect(query("#modal").hidden).toBe(false);
      expect(document.activeElement).toBe(query("#ok"));
      expect(query("#background").inert).toBe(true);
      expect(document.body.style.overflow).toBe("hidden");
      dialogEvents.stop();
    });

    it("owns no panel after disconnect, so a leaving one releases and adopts nothing", () => {
      const instance = controller();
      instance.disconnect();
      instance.open();
      const leaving = panel();
      const remaining = leaving.cloneNode(true) as HTMLElement;
      for (const node of Array.from(remaining.querySelectorAll<HTMLElement>("[id]"))) {
        node.removeAttribute("id");
      }
      remaining.removeAttribute("data-placement");
      remaining.setAttribute("data-state", "open");
      remaining.hidden = false;
      leaving.after(remaining);
      capture.clear();

      leaving.remove();
      instance.panelTargetDisconnected(leaving);

      expect(modalEffects()).toEqual(released);
      expect(remaining.hasAttribute("data-placement")).toBe(false);
      expect(remaining.getAttribute("data-state")).toBe("open");
      expect(overlay().getAttribute("data-state")).toBe("closed");
      expect(instance.openValue).toBe(false);
      expect(capture.seen).toEqual([]);
    });
  });

  // --- A panel that moves or stops resolving ---

  describe("a panel that moves or stops resolving", () => {
    const targetAttribute = "data-stimeo--drawer-target";
    const root = () => document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement;
    const controller = () => {
      const instance = application.getControllerForElementAndIdentifier(root(), "stimeo--drawer");
      if (!(instance instanceof DrawerController)) throw new Error("drawer controller not found");
      return instance;
    };
    const background = () => document.getElementById("background") as HTMLElement;
    const stateOf = (element: HTMLElement) => [
      element.getAttribute("data-state"),
      element.hidden,
      element.getAttribute("data-placement"),
    ];
    /** Focuses a button outside the drawer, so a close has an opener of its own to return to. */
    const focusElsewhere = (): HTMLElement => {
      const elsewhere = document.createElement("button");
      elsewhere.textContent = "Elsewhere";
      document.body.prepend(elsewhere);
      elsewhere.focus();
      return elsewhere;
    };
    /** Moves the panel into a new wrapper inside the overlay, where it stays the panel target. */
    const moveWithinOverlay = (moving: HTMLElement): void => {
      const holder = document.createElement("div");
      overlay().append(holder);
      holder.append(moving);
    };
    /** A drawer whose panel and overlay are authored without the attributes it writes. */
    const BARE = `
      <p id="background">Background</p>
      <div data-controller="stimeo--drawer">
        <button id="trigger" data-stimeo--drawer-target="trigger"
                data-action="stimeo--drawer#open">Open</button>
        <div data-stimeo--drawer-target="overlay">
          <div data-stimeo--drawer-target="panel" role="dialog" aria-modal="true"
               aria-label="Settings">
            <button id="inside">Save</button>
          </div>
        </div>
      </div>`;
    const remount = async (markup: string) => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = markup;
      application = Application.start();
      application.register("stimeo--drawer", DrawerController);
      await tick();
    };

    it("keeps an open panel that moves within the element open, opener included", async () => {
      const elsewhere = focusElsewhere();
      controller().open();
      const moving = panel();
      moveWithinOverlay(moving);
      await tick();

      expect(stateOf(moving)).toEqual(["open", false, "right"]);
      expect(overlay().getAttribute("data-state")).toBe("open");
      expect(document.body.style.overflow).toBe("hidden");
      expect(background().inert).toBe(true);
      controller().close();
      expect(document.activeElement).toBe(elsewhere);
    });

    it("keeps the exit transition of a panel that moves within the element while it closes", async () => {
      vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
      vi.useFakeTimers();
      controller().open();
      controller().close(); // exit transition pending
      const moving = panel();
      moveWithinOverlay(moving);
      await vi.advanceTimersByTimeAsync(0);

      expect(stateOf(moving)).toEqual(["closed", false, "right"]);
      expect(moving.hasAttribute("inert")).toBe(true);

      vi.advanceTimersByTime(250);

      expect(moving.hidden).toBe(true);
      expect(moving.hasAttribute("inert")).toBe(false);
    });

    it("reports nothing while an open panel moves within the element", async () => {
      controller().open();
      const capture = captureStateEvents("stimeo--drawer");
      moveWithinOverlay(panel());
      await tick();

      expect(capture.seen).toEqual([]);
      capture.stop();
    });

    it("closes a moved panel that another panel now precedes, and adopts that one", async () => {
      controller().open();
      const moving = panel();
      const ahead = moving.cloneNode(true) as HTMLElement;
      ahead.querySelector("#inside")?.setAttribute("id", "ahead-inside");
      ahead.querySelector("#close")?.removeAttribute("id");
      ahead.querySelector("#drawer-title")?.removeAttribute("id");
      moving.after(ahead);
      await tick();
      ahead.after(moving);
      await tick();

      expect(moving.getAttribute("data-state")).toBe("closed");
      expect(moving.hidden).toBe(true);
      expect(ahead.getAttribute("data-state")).toBe("open");
      expect(document.body.style.overflow).toBe("hidden");
      expect(document.activeElement?.id).toBe("ahead-inside");
    });

    it("returns a panel that loses its target token while keeping the open modal", async () => {
      await remount(BARE);
      trigger().focus();
      controller().open();
      const departed = panel();
      departed.removeAttribute(targetAttribute);
      await tick();

      expect(stateOf(departed)).toEqual([null, false, null]);
      expect(overlay().getAttribute("data-state")).toBe("open");
      expect(overlay().hidden).toBe(false);
      expect(document.body.style.overflow).toBe("hidden");
      expect((document.getElementById("background") as HTMLElement).inert).toBe(true);
    });

    it("gives a closed panel that loses its target token the visibility it was authored with", async () => {
      await remount(BARE);
      const departed = panel();
      expect(stateOf(departed)).toEqual(["closed", true, "right"]);
      departed.removeAttribute(targetAttribute);
      await tick();

      expect(stateOf(departed)).toEqual([null, false, null]);
    });

    it("keeps a replacement closed when it arrives open into a closed drawer", async () => {
      const replacement = panel().cloneNode(true) as HTMLElement;
      replacement.setAttribute("data-state", "open");
      replacement.hidden = true;
      panel().replaceWith(replacement);
      await tick();

      expect(replacement.getAttribute("data-state")).toBe("closed");
      expect(replacement.hidden).toBe(true);
      expect(overlay().getAttribute("data-state")).toBe("closed");
      expect(document.body.style.overflow).toBe("");
    });

    it("gives the panel back its own values when the drawer loses its controller", async () => {
      await remount(BARE);
      controller().open();
      const departed = panel();
      root().removeAttribute("data-controller");
      await tick();

      expect(stateOf(departed)).toEqual([null, false, null]);
      expect(document.body.style.overflow).toBe("");
    });

    it("keeps a value the page wrote on the panel after the controller did", async () => {
      controller().open();
      const departed = panel();
      departed.setAttribute("hidden", "until-found");
      departed.removeAttribute(targetAttribute);
      await tick();

      expect(departed.getAttribute("hidden")).toBe("until-found");
      expect(overlay().getAttribute("data-state")).toBe("open");
      expect(document.body.style.overflow).toBe("hidden");
    });

    it("keeps what it wrote on a panel that leaves with the controller element", async () => {
      controller().open();
      const departing = panel();
      root().remove();
      await tick();

      expect(stateOf(departing)).toEqual(["open", false, "right"]);
      expect(document.body.style.overflow).toBe("");
    });
  });

  // --- An overlay that replaces the current one ---

  describe("an overlay that replaces the current one", () => {
    /** A backdrop overlay beside the panel rather than around it, so it can change alone. */
    const SIBLING_OVERLAY = `
      <p id="background">Background</p>
      <div data-controller="stimeo--drawer">
        <button id="trigger" data-stimeo--drawer-target="trigger"
                data-action="stimeo--drawer#open">Open</button>
        <div data-stimeo--drawer-target="overlay"
             data-action="click->stimeo--drawer#closeOnBackdrop" hidden></div>
        <div data-stimeo--drawer-target="panel" role="dialog" aria-modal="true"
             aria-label="Settings" data-state="closed" hidden>
          <button id="inside">Save</button>
          <button id="close" data-action="stimeo--drawer#close">Close</button>
        </div>
      </div>`;
    const targetAttribute = "data-stimeo--drawer-target";
    const root = () => document.querySelector("[data-controller='stimeo--drawer']") as HTMLElement;
    const controller = () => {
      const instance = application.getControllerForElementAndIdentifier(root(), "stimeo--drawer");
      if (!(instance instanceof DrawerController)) throw new Error("drawer controller not found");
      return instance;
    };
    /** A server-rendered overlay, `hidden` and without `data-state` as the markup authors it. */
    const overlayCopy = (): HTMLElement => {
      const copy = overlay().cloneNode(true) as HTMLElement;
      copy.removeAttribute("data-state");
      copy.hidden = true;
      return copy;
    };
    const stateOf = (element: HTMLElement) => [element.getAttribute("data-state"), element.hidden];
    /** Collects the writes to `attributes` on `element` that `act` causes. */
    const attributeWrites = async (element: Element, attributes: string[], act: () => void) => {
      const records: MutationRecord[] = [];
      const observer = new MutationObserver((batch) => records.push(...batch));
      observer.observe(element, { attributes: true, attributeFilter: attributes });
      act();
      await tick();
      records.push(...observer.takeRecords());
      observer.disconnect();
      return records;
    };

    beforeEach(async () => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = SIBLING_OVERLAY;
      application = Application.start();
      application.register("stimeo--drawer", DrawerController);
      await tick();
    });

    it("opens an overlay that replaces the current one in one task while the drawer is open", async () => {
      controller().open();
      const successor = overlayCopy();
      overlay().replaceWith(successor);
      await tick();

      expect(stateOf(successor)).toEqual(["open", false]);
    });

    it("opens the overlay that stays after an earlier one leaves while the drawer is open", async () => {
      controller().open();
      const original = overlay();
      const successor = overlayCopy();
      original.after(successor);
      await tick();
      original.remove();
      await tick();

      expect(stateOf(successor)).toEqual(["open", false]);
    });

    it("closes an overlay that replaces the current one while the drawer is closed", async () => {
      const successor = overlayCopy();
      successor.setAttribute("data-state", "open");
      successor.hidden = false;
      overlay().replaceWith(successor);
      await tick();

      expect(stateOf(successor)).toEqual(["closed", true]);
    });

    it("keeps an overlay that replaces the current one shown until the close transition ends", async () => {
      vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
      vi.useFakeTimers();
      controller().open();
      controller().close(); // exit transition pending
      const successor = overlayCopy();
      overlay().replaceWith(successor);
      await vi.advanceTimersByTimeAsync(0);

      expect(stateOf(successor)).toEqual(["closed", false]);

      vi.advanceTimersByTime(250);

      expect(stateOf(successor)).toEqual(["closed", true]);
      expect(document.body.style.overflow).toBe("");
    });

    it("syncs an overlay that arrives after the only one left", async () => {
      controller().open();
      const arrival = overlayCopy();
      overlay().remove();
      await tick();
      root().append(arrival);
      await tick();

      expect(stateOf(arrival)).toEqual(["open", false]);
    });

    it("keeps working when the only overlay leaves", async () => {
      controller().open();
      overlay().remove();
      await tick();
      controller().close();

      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(document.body.style.overflow).toBe("");
    });

    it("reports nothing while it syncs a replacing overlay", async () => {
      controller().open();
      const capture = captureStateEvents("stimeo--drawer");
      overlay().replaceWith(overlayCopy());
      await tick();
      const original = overlay();
      original.after(overlayCopy());
      await tick();
      original.remove();
      await tick();

      expect(capture.seen).toEqual([]);
      capture.stop();
    });

    it("syncs nothing once it has disconnected", async () => {
      controller().open();
      const original = overlay();
      const successor = overlayCopy();
      original.after(successor);
      await tick();
      controller().disconnect();
      original.remove();
      await tick();

      expect(stateOf(successor)).toEqual([null, true]);
    });

    it("gives an overlay left in the page without its target token its own values back", async () => {
      controller().open();
      const original = overlay();
      const successor = overlayCopy();
      original.after(successor);
      await tick();
      original.removeAttribute(targetAttribute);
      await tick();

      expect(stateOf(original)).toEqual([null, true]);
      expect(stateOf(successor)).toEqual(["open", false]);
    });

    it("keeps the drawer open when the only overlay loses its target token", async () => {
      controller().open();
      const only = overlay();
      only.removeAttribute(targetAttribute);
      await tick();

      expect(stateOf(only)).toEqual([null, true]);
      expect(panel().getAttribute("data-state")).toBe("open");
      expect(document.body.style.overflow).toBe("hidden");
    });

    it("gives the overlay back its own values when the drawer loses its controller", async () => {
      controller().open();
      const departed = overlay();
      root().removeAttribute("data-controller");
      await tick();

      expect(stateOf(departed)).toEqual([null, true]);
      expect(document.body.style.overflow).toBe("");
    });

    it("gives an authored-visible overlay its visibility back when the controller goes", async () => {
      const fresh = overlayCopy();
      fresh.hidden = false;
      overlay().replaceWith(fresh);
      await tick();
      expect(stateOf(fresh)).toEqual(["closed", true]);

      root().removeAttribute("data-controller");
      await tick();

      expect(stateOf(fresh)).toEqual([null, false]);
    });

    it("keeps a value the page wrote on the overlay after the controller did", async () => {
      controller().open();
      const departed = overlay();
      departed.setAttribute("data-state", "page");
      departed.setAttribute("hidden", "until-found");
      root().removeAttribute("data-controller");
      await tick();

      expect(departed.getAttribute("data-state")).toBe("page");
      expect(departed.getAttribute("hidden")).toBe("until-found");
    });

    it("keeps what it wrote on an overlay that moves within the element", async () => {
      controller().open();
      const moving = overlay();

      const writes = await attributeWrites(moving, ["data-state", "hidden"], () =>
        root().append(moving),
      );

      expect(stateOf(moving)).toEqual(["open", false]);
      expect(writes).toEqual([]);
    });
  });

  it("puts focus on the panel when the overlay is pressed, and the click still closes", () => {
    drawerController().open();
    const events = captureStateEvents("stimeo--drawer");
    const press = new PointerEvent("pointerdown", { bubbles: true, cancelable: true });
    overlay().dispatchEvent(press);

    expect(press.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(panel());
    expect(panel().getAttribute("tabindex")).toBe("-1");
    expect(events.names()).toEqual([]);

    overlay().click();

    expect(events.reasons()).toEqual(["outside"]);
    expect(panel().hidden).toBe(true);
    expect(document.activeElement).toBe(trigger());
    events.stop();
  });

  describe("the close transition", () => {
    const inside = () => document.getElementById("inside") as HTMLButtonElement;
    /** Opens the drawer and starts an exit transition that stays pending. */
    const startClosing = () => {
      vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
      drawerController().open();
      drawerController().close();
    };
    /** Drops focus from the element that holds it to the page. */
    const dropFocus = () => (document.activeElement as HTMLElement).blur();
    /** The controller's element: the trigger, the overlay and whatever else the shell holds. */
    const shell = () => trigger().parentElement as HTMLElement;
    /** Whether the panel and the overlay are `inert`, in that order. */
    const leaving = () => [panel(), overlay()].map((element) => element.hasAttribute("inert"));

    it("takes no Tab once closing has started", () => {
      startClosing();
      const tab = keyEvent("Tab");
      keyboardPress(trigger(), tab);

      expect(tab.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(trigger());
    });

    it("takes no press once closing has started", () => {
      startClosing();
      const press = new PointerEvent("pointerdown", { bubbles: true, cancelable: true });
      overlay().dispatchEvent(press);

      expect(press.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(trigger());
      expect(panel().hasAttribute("tabindex")).toBe(false);
    });

    it("takes back the tabindex kept on a panel that held focus once the exit ends", () => {
      vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
      const drawer = drawerController();
      drawer.open();
      overlay().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
      // Nowhere to return focus to: the drawer was opened from the page and has no trigger.
      trigger().remove();
      drawer.close();
      expect(document.activeElement).toBe(panel());
      expect(panel().getAttribute("tabindex")).toBe("-1");

      // An inert panel cannot keep focus; the page takes it.
      dropFocus();
      dispatchPanelTransition(panel(), "transitionend", "transform");

      expect(panel().hidden).toBe(true);
      expect(panel().hasAttribute("tabindex")).toBe(false);
    });

    it.each([
      [
        "stops being a target",
        (kept: HTMLElement) => kept.removeAttribute("data-stimeo--drawer-target"),
      ],
      ["is replaced", (kept: HTMLElement, successor: HTMLElement) => kept.replaceWith(successor)],
    ])(
      "takes back the tabindex kept on a panel that %s during the exit",
      async (_change, change) => {
        const successor = panel().cloneNode(true) as HTMLElement;
        vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
        const drawer = drawerController();
        drawer.open();
        overlay().dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, cancelable: true }),
        );
        // Nowhere to return focus to: the drawer was opened from the page and has no trigger.
        trigger().remove();
        drawer.close();
        const kept = panel();
        expect(document.activeElement).toBe(kept);
        expect(kept.getAttribute("tabindex")).toBe("-1");

        // An inert panel cannot keep focus; the page takes it.
        dropFocus();
        change(kept, successor);
        await tick();

        expect(kept.hasAttribute("tabindex")).toBe(false);
      },
    );

    it("takes no Escape and reports nothing more while the exit is pending", () => {
      startClosing();
      const events = captureStateEvents("stimeo--drawer");
      const escapeKey = keyEvent("Escape");
      keyboardPress(document.activeElement as HTMLElement, escapeKey);
      overlay().click();
      drawerController().close();

      expect(escapeKey.defaultPrevented).toBe(false);
      expect(events.names()).toEqual([]);
      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(panel().hidden).toBe(false);
      events.stop();

      dispatchPanelTransition(panel(), "transitionend", "transform");

      expect(panel().hidden).toBe(true);
    });

    it("writes the leaving state back, inert included, after a morph to the server's markup", async () => {
      startClosing();
      // What a morph does: the server's markup comes back, without `inert` or any record.
      for (const element of [panel(), overlay()]) {
        dropInertAndRecords(element);
        element.setAttribute("hidden", "");
      }
      shell().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
      await flushMicrotasks();

      expect(panel().getAttribute("data-state")).toBe("closed");
      expect([panel().hidden, overlay().hidden]).toEqual([false, false]);
      expect(leaving()).toEqual([true, true]);

      dispatchPanelTransition(panel(), "transitionend", "transform");

      expect([panel().hidden, overlay().hidden]).toEqual([true, true]);
      expect(leaving()).toEqual([false, false]);
    });

    it("gives an overlay that stops being a target during the exit its inert back at once", async () => {
      startClosing();
      const former = overlay();
      expect(former.hasAttribute("inert")).toBe(true);

      former.removeAttribute("data-stimeo--drawer-target");
      await tick();

      expect(former.hasAttribute("inert")).toBe(false);
      expect(panel().hasAttribute("inert")).toBe(true);
    });

    describe("beside another modal in the same shell", () => {
      it("stays inert through the exit when the modal beneath closes first", () => {
        const beneath = openUpperModal(shell());
        startClosing();
        keyboardPress(beneath.first, "Escape");

        expect(beneath.escapes()).toBe(1);
        expect(leaving()).toEqual([true, true]);

        dispatchPanelTransition(panel(), "transitionend", "transform");

        expect(panel().hidden).toBe(true);
        expect(document.querySelectorAll("[inert]")).toHaveLength(0);
      });

      it("stays inert through the exit when a modal opened above it closes first", () => {
        vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
        drawerController().open();
        const upper = openUpperModal(shell());
        drawerController().close();
        keyboardPress(upper.first, "Escape");

        expect(upper.escapes()).toBe(1);
        expect(leaving()).toEqual([true, true]);

        dispatchPanelTransition(panel(), "transitionend", "transform");

        expect(panel().hidden).toBe(true);
        expect(document.querySelectorAll("[inert]")).toHaveLength(0);
      });

      it("leaves no inert behind when a morph lands after the modal beneath has closed", async () => {
        const beneath = openUpperModal(shell());
        startClosing();
        keyboardPress(beneath.first, "Escape");
        for (const element of [panel(), overlay()]) dropInertAndRecords(element);
        shell().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
        await flushMicrotasks();

        expect(leaving()).toEqual([true, true]);

        dispatchPanelTransition(panel(), "transitionend", "transform");

        expect(document.querySelectorAll("[inert]")).toHaveLength(0);
        drawerController().open();
        expect(document.activeElement).toBe(inside());
      });

      it.each(["beneath", "above"])(
        "stays inert when a morph reaches the page before the shell first and the modal %s then closes",
        async (position) => {
          vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
          if (position === "above") drawerController().open();
          const other = openUpperModal(shell());
          if (position === "beneath") drawerController().open();
          drawerController().close();
          // Turbo reports the elements it rendered in document order: the traps hear of the
          // paragraph before the shell, and repair, before the drawer hears of its own element.
          for (const element of [panel(), overlay()]) dropInertAndRecords(element);
          document
            .getElementById("background")
            ?.dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
          shell().dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
          await flushMicrotasks();
          expect(leaving()).toEqual([true, true]);

          keyboardPress(other.first, "Escape");
          expect(other.escapes()).toBe(1);
          expect(leaving()).toEqual([true, true]);

          dispatchPanelTransition(panel(), "transitionend", "transform");
          expect(document.querySelectorAll("[inert]")).toHaveLength(0);
        },
      );

      it("stays background of a modal opened during the exit, through its end", () => {
        startClosing();
        const upper = openUpperModal(shell());

        dispatchPanelTransition(panel(), "transitionend", "transform");

        expect(overlay().hasAttribute("inert")).toBe(true);
        expect(upper.operable()).toBe(true);

        keyboardPress(upper.first, "Escape");

        expect(document.querySelectorAll("[inert]")).toHaveLength(0);
      });
    });

    it("hands Escape to the modal beneath as soon as closing starts", () => {
      const beneath = openUpperModal();
      startClosing();

      expect(document.activeElement).toBe(beneath.first);
      keyboardPress(beneath.first, "Escape");

      expect(beneath.escapes()).toBe(1);
      expect(panel().hidden).toBe(false);
    });

    it("moves focus into the panel when a modal above closes with nowhere to return to before the exit starts", () => {
      drawerController().open();
      dropFocus();
      const upper = openUpperModal();
      keyboardPress(upper.first, "Escape");

      expect(upper.escapes()).toBe(1);
      expect(document.activeElement).toBe(inside());
    });

    it("hands its way back to a modal opened from it when it closes beneath that modal", () => {
      vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
      trigger().focus();
      drawerController().open();
      const upper = openUpperModal();
      drawerController().close();

      expect(document.activeElement).toBe(upper.first);
      expect(upper.operable()).toBe(true);

      keyboardPress(upper.first, "Escape");

      expect(upper.escapes()).toBe(1);
      expect(document.activeElement).toBe(trigger());
    });

    it("takes no focus when a modal above closes with nowhere to return to", () => {
      vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
      drawerController().open();
      dropFocus();
      const upper = openUpperModal();
      drawerController().close();
      keyboardPress(upper.first, "Escape");

      expect(upper.escapes()).toBe(1);
      expect(panel().contains(document.activeElement)).toBe(false);

      dispatchPanelTransition(panel(), "transitionend", "transform");

      expect(panel().contains(document.activeElement)).toBe(false);
    });

    it("opens again as any opening does: the inert is given back and focus moves inside", () => {
      startClosing();
      expect(panel().hasAttribute("inert")).toBe(true);
      dropFocus();
      drawerController().open();

      expect(panel().hasAttribute("inert")).toBe(false);
      expect(overlay().hasAttribute("inert")).toBe(false);
      expect(document.activeElement).toBe(inside());
      expect(document.body.style.overflow).toBe("hidden");
      expect(trigger().closest("[inert]")).not.toBeNull();

      dispatchPanelTransition(panel(), "transitionend", "transform");

      expect(panel().hidden).toBe(false);
    });

    it("returns focus to where the drawer was opened from last, not to where it first opened", () => {
      const origin = document.createElement("button");
      document.body.prepend(origin);
      origin.focus();
      startClosing();
      expect(document.activeElement).toBe(origin);

      trigger().focus();
      drawerController().open();
      drawerController().close();

      expect(document.activeElement).toBe(trigger());
    });

    it("closes once when a focus listener closes the drawer it reopens", () => {
      startClosing();
      dropFocus();
      const events = captureStateEvents("stimeo--drawer");
      panel().addEventListener("focusin", () => drawerController().close(), { once: true });
      drawerController().open();

      expect(events.names()).toEqual(["open", "close"]);
      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(panel().hidden).toBe(false);
      expect(panel().hasAttribute("inert")).toBe(true);
      expect(document.body.style.overflow).toBe("");
      events.stop();

      dispatchPanelTransition(panel(), "transitionend", "transform");

      expect(panel().hidden).toBe(true);
      expect(document.activeElement).toBe(trigger());
    });

    it("keeps the drawer open when the focus its closing returns opens it again", () => {
      vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
      trigger().focus();
      drawerController().open();
      const events = captureStateEvents("stimeo--drawer");
      trigger().addEventListener("focus", () => drawerController().open(), { once: true });
      drawerController().close();

      expect(events.names()).toEqual(["close", "open"]);
      expect(panel().getAttribute("data-state")).toBe("open");
      expect(panel().hidden).toBe(false);
      expect(panel().hasAttribute("inert")).toBe(false);
      expect(document.body.style.overflow).toBe("hidden");
      events.stop();
    });

    it("opens above a modal that was opened over it before it closed", () => {
      vi.spyOn(window, "getComputedStyle").mockReturnValue(transitionStyle());
      drawerController().open();
      const upper = openUpperModal();
      drawerController().close();
      drawerController().open();

      expect(document.activeElement).toBe(inside());
      expect(upper.operable()).toBe(false);

      keyboardPress(inside(), "Escape");

      expect(upper.escapes()).toBe(0);
      expect(panel().getAttribute("data-state")).toBe("closed");
      expect(upper.operable()).toBe(true);
      expect(document.activeElement).toBe(upper.first);
    });

    it("keeps an overlay that replaces the leaving one inert until the exit ends", async () => {
      startClosing();
      const leaving = overlay();
      const successor = leaving.cloneNode(false) as HTMLElement;
      successor.removeAttribute("inert");
      leaving.before(successor);
      await tick();

      expect(overlay()).toBe(successor);
      expect(successor.hidden).toBe(false);
      expect(successor.hasAttribute("inert")).toBe(true);

      dispatchPanelTransition(panel(), "transitionend", "transform");

      expect(successor.hidden).toBe(true);
      expect(successor.hasAttribute("inert")).toBe(false);
    });

    it("gives back the inert a copy of the page carries from an exit that was running", async () => {
      startClosing();
      expect(panel().hasAttribute("inert")).toBe(true);

      application = await restoreFromCache(application, (restored) =>
        restored.register("stimeo--drawer", DrawerController),
      );

      expect(panel().hidden).toBe(true);
      expect(panel().hasAttribute("inert")).toBe(false);
      expect(overlay().hasAttribute("inert")).toBe(false);
    });
  });
});

describe("DrawerController initial open and placement value", () => {
  let application: Application;

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    document.body.style.overflow = "";
  });

  it("opens on connect when the open value is true", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--drawer" data-stimeo--drawer-open-value="true"
           data-stimeo--drawer-placement-value="left">
        <div data-stimeo--drawer-target="overlay">
          <div data-stimeo--drawer-target="panel" role="dialog" aria-modal="true"
                 aria-label="Menu" data-state="closed" hidden>
            <button id="x">Item</button>
          </div>
        </div>
      </div>`;
    application = Application.start();
    application.register("stimeo--drawer", DrawerController);
    await tick();

    const panel = document.querySelector<HTMLElement>(
      "[data-stimeo--drawer-target='panel']",
    ) as HTMLElement;
    expect(panel.getAttribute("data-state")).toBe("open");
    expect(panel.hidden).toBe(false);
    expect(panel.getAttribute("data-placement")).toBe("left");
  });

  it("reads the open Value at connect only and leaves the drawer alone on a later declaration", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--drawer" data-stimeo--drawer-open-value="false">
        <button id="opener" data-action="stimeo--drawer#open">Open</button>
        <div data-stimeo--drawer-target="overlay">
          <div data-stimeo--drawer-target="panel" role="dialog" aria-modal="true"
                 aria-label="Menu" data-state="closed" hidden>
            <button id="inside">Save</button>
          </div>
        </div>
      </div>`;
    application = Application.start();
    application.register("stimeo--drawer", DrawerController);
    await tick();
    const host = document.querySelector<HTMLElement>(
      "[data-controller='stimeo--drawer']",
    ) as HTMLElement;
    const panel = document.querySelector<HTMLElement>(
      "[data-stimeo--drawer-target='panel']",
    ) as HTMLElement;

    host.setAttribute("data-stimeo--drawer-open-value", "true");
    await tick();
    expect(panel.getAttribute("data-state")).toBe("closed");
    expect(panel.hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");

    // A drawer the user opened stays open over a declaration that says closed.
    (document.getElementById("opener") as HTMLElement).click();
    expect(panel.getAttribute("data-state")).toBe("open");
    host.setAttribute("data-stimeo--drawer-open-value", "false");
    await tick();
    expect(panel.getAttribute("data-state")).toBe("open");
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("follows an open Value that a morph changes, once per change", async () => {
    const page = (open: boolean) => {
      const root = document.createElement("main");
      root.innerHTML = `
        <div id="host" data-controller="stimeo--drawer" data-stimeo--drawer-open-value="${open}">
          <div id="overlay" data-stimeo--drawer-target="overlay">
            <div id="panel" data-stimeo--drawer-target="panel" role="dialog" aria-label="Menu" hidden>
              <button data-action="stimeo--drawer#close">Close</button></div></div></div>`;
      return root;
    };
    document.body.replaceChildren(page(false));
    application = Application.start();
    application.register("stimeo--drawer", DrawerController);
    await tick();
    const main = query("main");
    const panel = query("#panel");

    morphElement(main, page(true));
    await tick();
    expect(panel.hidden).toBe(false);

    query("button", panel).click();
    morphElement(main, page(true));
    await tick();
    expect(panel.hidden).toBe(true);
  });

  it("opens on a fresh render whose panel the server wrote open (DOM wins over Value)", async () => {
    // The server renders the panel open (data-state="open", no `hidden`) while the
    // declarative open Value says false. The panel decides, and the FocusTrap is taken.
    document.body.innerHTML = `
      <p id="background">Background</p>
      <div data-controller="stimeo--drawer" data-stimeo--drawer-open-value="false">
        <div data-stimeo--drawer-target="overlay">
          <div data-stimeo--drawer-target="panel" role="dialog" aria-modal="true"
                 aria-label="Menu" data-state="open">
            <button id="inside">Save</button>
          </div>
        </div>
      </div>`;
    application = Application.start();
    application.register("stimeo--drawer", DrawerController);
    await tick();

    const panel = document.querySelector<HTMLElement>(
      "[data-stimeo--drawer-target='panel']",
    ) as HTMLElement;
    expect(panel.getAttribute("data-state")).toBe("open");
    expect(panel.hidden).toBe(false);
    // The trap is genuinely active: it locked background scroll.
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("stays closed on connect when neither the DOM nor the Value says open", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--drawer" data-stimeo--drawer-open-value="false">
        <div data-stimeo--drawer-target="overlay">
          <div data-stimeo--drawer-target="panel" role="dialog" aria-modal="true"
                 aria-label="Menu" data-state="closed" hidden>
            <button id="inside">Save</button>
          </div>
        </div>
      </div>`;
    application = Application.start();
    application.register("stimeo--drawer", DrawerController);
    await tick();

    const panel = document.querySelector<HTMLElement>(
      "[data-stimeo--drawer-target='panel']",
    ) as HTMLElement;
    expect(panel.getAttribute("data-state")).toBe("closed");
    expect(panel.hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
  });

  it("defaults data-placement to right when no placement value is set", async () => {
    // Markup that omits the value gets placement "right".
    document.body.innerHTML = `
      <div data-controller="stimeo--drawer">
        <div data-stimeo--drawer-target="overlay">
          <div data-stimeo--drawer-target="panel" role="dialog" aria-modal="true"
               aria-label="Menu" data-state="closed" hidden>
            <button id="x">Item</button>
          </div>
        </div>
      </div>`;
    application = Application.start();
    application.register("stimeo--drawer", DrawerController);
    await tick();

    const panel = document.querySelector<HTMLElement>(
      "[data-stimeo--drawer-target='panel']",
    ) as HTMLElement;
    expect(panel.getAttribute("data-placement")).toBe("right");
  });

  it("falls back to right when the placement value is not a known edge", async () => {
    // The reflected hook only ever carries left/right/top/bottom; anything else
    // (a typo like "diagonal") normalizes to the default so consumer CSS keyed
    // on data-placement always has a valid edge to match.
    document.body.innerHTML = `
      <div data-controller="stimeo--drawer" data-stimeo--drawer-placement-value="diagonal">
        <div data-stimeo--drawer-target="overlay">
          <div data-stimeo--drawer-target="panel" role="dialog" aria-modal="true"
               aria-label="Menu" data-state="closed" hidden>
            <button id="x">Item</button>
          </div>
        </div>
      </div>`;
    application = Application.start();
    application.register("stimeo--drawer", DrawerController);
    await tick();

    const panel = document.querySelector<HTMLElement>(
      "[data-stimeo--drawer-target='panel']",
    ) as HTMLElement;
    expect(panel.getAttribute("data-placement")).toBe("right");
  });
});

/** What DrawerController writes, or reads, while the token of one of its targets is briefly away. */
describe("DrawerController with a target that is briefly not one", () => {
  const open = (controller: gap.Actions) => void controller.open?.();
  const close = (controller: gap.Actions) => void controller.close?.();

  gap.describeTargetGap([
    ...gap.gapCases("drawer", DrawerController, gap.modal("panel", "dialog"), "", {
      trigger: gap.read(open, close),
    }),
  ]);
});
