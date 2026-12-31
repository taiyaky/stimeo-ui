import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastController } from "../src/controllers/toast_controller";
import { exitChecks, isLeaving } from "../src/utils/retreat_focus";
import { expectNoA11yViolations } from "./helpers/a11y";
import { recordInertReturns } from "./helpers/inert_returns";
import { press as pressKey } from "./helpers/keyboard";
import { recordListeners } from "./helpers/listeners";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication, restoreFromCache } from "./helpers/stimulus";
import { flushMicrotasks, tick } from "./helpers/timing";
import { morphAttributes } from "./helpers/turbo_morph";
import { writeValueAttribute } from "./helpers/value_delivery";

/**
 * Behavioral tests for {@link ToastController}: list/live-region semantics,
 * delegated interaction, timer policy, the `max` limit and the toasts hover or focus
 * keeps out of its reach, public events, and Turbo-safe teardown.
 */
describe("ToastController", () => {
  let application: Application;

  const markup = ({
    suffix = "",
    duration = 200,
    max = 2,
    includeValues = true,
  }: {
    suffix?: string;
    duration?: number;
    max?: number;
    includeValues?: boolean;
  } = {}) => `
    <div id="toast-root${suffix}" data-controller="stimeo--toast"
         ${includeValues ? `data-stimeo--toast-duration-value="${duration}"` : ""}
         ${includeValues ? `data-stimeo--toast-max-value="${max}"` : ""}>
      <button id="show-trigger${suffix}" type="button"
              data-action="click->stimeo--toast#show"
              data-stimeo--toast-message-param="Param notification"
              data-stimeo--toast-type-param="alert">Show</button>
      <div role="region" aria-label="Notifications">
        <ol id="toast-list${suffix}" data-stimeo--toast-target="list"></ol>
        <template data-stimeo--toast-target="template">
          <li data-stimeo--toast-target="item" tabindex="0">
            <span role="status" data-toast-slot="message"></span>
            <button type="button" data-toast-dismiss>Dismiss</button>
          </li>
        </template>
      </div>
    </div>`;

  const requireElement = <T extends Element>(selector: string): T => {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Element not found: ${selector}`);
    return element;
  };

  const root = (suffix = "") => requireElement<HTMLElement>(`#toast-root${suffix}`);
  const list = (suffix = "") => requireElement<HTMLOListElement>(`#toast-list${suffix}`);
  const controller = (suffix = "") => {
    const instance = application.getControllerForElementAndIdentifier(
      root(suffix),
      "stimeo--toast",
    );
    if (!(instance instanceof ToastController)) throw new Error("Toast controller not connected");
    return instance;
  };
  /**
   * Disconnects the controller as a page that takes its identifier away does, in one go. The
   * identifier is back by the time Stimulus looks, so the test makes the calls of a reconnection.
   */
  const turnOff = () => {
    const [host, instance] = [root(), controller()];
    host.removeAttribute("data-controller");
    instance.disconnect();
    host.setAttribute("data-controller", "stimeo--toast");
  };
  const item = (suffix = "") =>
    requireElement<HTMLElement>(`#toast-list${suffix} [data-stimeo--toast-target='item']`);
  const message = (toast: HTMLElement) =>
    toast.querySelector<HTMLElement>("[data-toast-slot='message']");
  const dismissButton = (toast: HTMLElement) =>
    toast.querySelector<HTMLButtonElement>("[data-toast-dismiss]");

  const triggerShow = (text: string, type: "status" | "alert" = "status", suffix = "") => {
    controller(suffix).show(new CustomEvent("show", { detail: { message: text, type } }));
  };

  /**
   * Disarms auto-dismiss for the toasts shown after it. Required by every assertion
   * that runs on the real clock (axe, the virtual screen reader): those walk the DOM
   * over many awaited steps, and a toast removed by the fixture's duration timer
   * mid-walk changes what is being audited. `duration` is read as each toast is taken
   * on, so a toast already on screen keeps the deadline it was given.
   */
  const disableAutoDismiss = (suffix = "") => {
    controller(suffix).durationValue = 0;
  };

  /**
   * Rewrites the `duration` declaration and waits for Stimulus to deliver it, so the
   * assertions that follow see whatever the controller does with the change.
   */
  const declareDuration = (value: number) =>
    writeValueAttribute(root(), "data-stimeo--toast-duration-value", String(value));

  /** Mounts the fixture again with other Values, for a case the default ones do not cover. */
  const remount = async (options: { duration?: number; max?: number }) => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = markup(options);
    application = Application.start();
    application.register("stimeo--toast", ToastController);
    await tick();
  };

  /**
   * Shows a toast and makes the `itemTargetConnected` call Stimulus makes for it
   * directly, so a synchronous test takes the arrival on without waiting for the
   * MutationObserver delivery.
   */
  const showArmed = (text: string): HTMLElement => {
    triggerShow(text);
    const toast = list().lastElementChild;
    if (!(toast instanceof HTMLElement)) throw new Error(`Toast ${text} not appended`);
    controller().itemTargetConnected(toast);
    return toast;
  };

  /** The wording of every toast the list holds, in order. */
  const shownNames = () =>
    Array.from(list().children).map((toast) => message(toast as HTMLElement)?.textContent);

  /** Collects every later `dismiss` as `"<reason> <wording>"`, in the order reported. */
  const recordDismissals = (): string[] => {
    const log: string[] = [];
    root().addEventListener("stimeo--toast:dismiss", (event) => {
      const { item: toast, reason } = (event as CustomEvent<{ item: HTMLElement; reason: string }>)
        .detail;
      log.push(`${reason} ${message(toast)?.textContent}`);
    });
    return log;
  };

  const dismissButtonOf = (toast: HTMLElement): HTMLButtonElement => {
    const button = dismissButton(toast);
    if (!button) throw new Error("Dismiss button not found");
    return button;
  };

  /** Dispatches `focusin` on `into` with the document body as the related target. */
  const focusIn = (into: HTMLElement) =>
    into.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: document.body }));

  /** Dispatches `focusout` on `from` with `to` as the related target. */
  const focusOut = (from: HTMLElement, to: Element | null) =>
    from.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to }));

  /**
   * Lets Stimulus deliver what the setup queued — a Value written through its setter is
   * reported again from a MutationObserver — so a later assertion sees only the pass the
   * test is about, as in a browser where those callbacks ran in an earlier task.
   */
  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(async () => {
    document.body.innerHTML = markup();
    application = Application.start();
    application.register("stimeo--toast", ToastController);
    await tick();
  });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(["explicit", "following", "preceding", "outside"] as const)(
    "preserves the reader's place on manual dismissal (%s)",
    (destination) => {
      disableAutoDismiss();
      const previous = requireElement<HTMLButtonElement>("#show-trigger");
      const next = document.createElement("button");
      if (destination !== "preceding") root().append(next);
      if (destination === "explicit")
        previous.setAttribute("data-stimeo--toast-target", "fallback");
      const toast = showArmed("Saved");
      const close = dismissButtonOf(toast);
      const expected = destination === "following" ? next : previous;
      if (destination === "outside") previous.focus();
      else close.focus();
      let focusBeforeRemoval = false;
      expected.addEventListener("focus", () => {
        focusBeforeRemoval = toast.isConnected;
      });
      close.click();
      expect(toast.isConnected).toBe(false);
      expect(document.activeElement === expected).toBe(true);
      expect(focusBeforeRemoval).toBe(destination !== "outside");
    },
  );

  it.each([false, true])(
    "skips a leaving toast on a second dismissal (fallback: %s)",
    (explicit) => {
      disableAutoDismiss();
      const first = showArmed("First");
      const second = showArmed("Second");
      first.style.transitionDuration = "1s";
      const close = dismissButtonOf(first);
      if (explicit) close.setAttribute("data-stimeo--toast-target", "fallback");
      close.click();
      expect(first.dataset.state).toBe("leaving");
      dismissButtonOf(second).focus();
      dismissButtonOf(second).click();
      expect(document.activeElement).toBe(requireElement("#show-trigger"));
    },
  );

  it("skips a toast whose phase has not yet been repainted after a morph", () => {
    disableAutoDismiss();
    const first = showArmed("First");
    const second = showArmed("Second");
    first.style.transitionDuration = "1s";
    dismissButtonOf(first).click();
    first.removeAttribute("data-state");
    first.dispatchEvent(new CustomEvent("turbo:morph-element", { bubbles: true }));
    dismissButtonOf(second).focus();
    controller().dismiss(second);
    expect(document.activeElement).toBe(requireElement("#show-trigger"));
  });

  it("skips an item the page marked leaving that the controller holds no phase for", () => {
    disableAutoDismiss();
    const toast = showArmed("Saved");
    const authored = document.createElement("li");
    authored.setAttribute("data-stimeo--toast-target", "item");
    authored.dataset.state = "leaving";
    const inside = document.createElement("button");
    authored.append(inside);
    list().append(authored);
    controller().itemTargetConnected(authored);
    dismissButtonOf(toast).focus();
    dismissButtonOf(toast).click();
    expect(document.activeElement).toBe(requireElement("#show-trigger"));
  });

  it("releases only its own exit check while disconnected", () => {
    const checks = exitChecks(root());
    const other = () => false;
    checks.add(other);
    const instance = controller();
    instance.disconnect();
    expect([...checks]).toEqual([other]);
    instance.connect();
    expect(checks.size).toBe(2);
    checks.delete(other);
  });

  it("leaves focus in place when a close button fires on an already leaving toast", () => {
    disableAutoDismiss();
    const previous = requireElement<HTMLButtonElement>("#show-trigger");
    const toast = showArmed("Saved");
    toast.style.transitionDuration = "1s";
    const close = dismissButtonOf(toast);
    previous.focus();
    close.click();
    expect(toast.dataset.state).toBe("leaving");
    const move = vi.spyOn(HTMLElement.prototype, "focus");
    close.click();
    expect(move).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(previous);
  });

  it("moves no focus out of a toast the page marked leaving when it is asked to go", () => {
    disableAutoDismiss();
    const toast = showArmed("Saved");
    const close = dismissButtonOf(toast);
    close.focus();
    toast.dataset.state = "leaving";
    close.click();
    expect(document.activeElement).toBe(close);
    expect(toast.isConnected).toBe(true);

    // Shown again by the page, it leaves on the same request and gives its focus up first.
    toast.dataset.state = "visible";
    close.click();
    expect(document.activeElement).toBe(requireElement("#show-trigger"));
    expect(toast.isConnected).toBe(false);
  });

  it.each(["release", "unload"] as const)(
    "keeps a toast that a focus handler releases during dismissal (%s)",
    (operation) => {
      disableAutoDismiss();
      const toast = showArmed("Saved");
      const close = dismissButtonOf(toast);
      const previous = requireElement<HTMLButtonElement>("#show-trigger");
      previous.addEventListener("focus", () => {
        if (operation === "unload") application.unload("stimeo--toast");
        else toast.removeAttribute("data-stimeo--toast-target");
      });
      close.focus();
      close.click();
      expect(document.activeElement).toBe(previous);
      expect(toast.isConnected).toBe(true);
      expect(toast.dataset.state).not.toBe("leaving");
    },
  );

  it("reports a toast once, for the reason it began to leave, when a focus handler dismisses it first", () => {
    vi.useFakeTimers();
    disableAutoDismiss();
    const toast = showArmed("Saved");
    toast.style.transitionDuration = "1s";
    const dismissed = recordDismissals();
    const close = dismissButtonOf(toast);
    // Focus goes to this button from the toast before the toast itself starts to leave.
    requireElement("#show-trigger").addEventListener("focus", () => controller().dismiss(toast));
    close.focus();
    close.click();
    expect(toast.dataset.state).toBe("leaving");
    vi.advanceTimersByTime(1000);
    expect(dismissed).toEqual(["api Saved"]);
    expect(toast.isConnected).toBe(false);
  });

  it.each([false, true])(
    "crosses the toast boundary with relatedTarget present=%s",
    async (present) => {
      vi.useFakeTimers();
      const toast = showArmed("Boundary");
      const enter = present
        ? new MouseEvent("mouseover", { bubbles: true, relatedTarget: null })
        : new Event("mouseover", { bubbles: true });
      toast.dispatchEvent(enter);
      expect(toast.getAttribute("data-paused")).toBe("true");
      const leave = present
        ? new MouseEvent("mouseout", { bubbles: true, relatedTarget: null })
        : new Event("mouseout", { bubbles: true });
      toast.dispatchEvent(leave);
      expect(toast.hasAttribute("data-paused")).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(toast.getAttribute("data-state")).toBe("leaving");
    },
  );

  it("does not cancel another item's zero-valued animation handle", () => {
    const frames = new Map<number, FrameRequestCallback>();
    const handles = [1, 0];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const handle = handles.shift() ?? 2;
      frames.set(handle, callback);
      return handle;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((handle) => {
      // Web IDL converts the handle to an unsigned long before cancellation.
      frames.delete(Number(handle) >>> 0);
    });
    showArmed("visible");
    frames.get(1)?.(0);
    frames.delete(1);
    const visible = item();
    showArmed("entering");
    const entering = list().lastElementChild as HTMLElement;
    dismissButton(visible)?.click();
    frames.get(0)?.(16);
    expect(entering.getAttribute("data-state")).toBe("visible");
    expect(visible.getAttribute("data-state")).toBe("leaving");
  });

  it.each([false, true])(
    "treats a removed toast returning after reconnect=%s as a new arrival",
    async (reconnect) => {
      await remount({ duration: 0, max: 0 });
      triggerShow("first");
      triggerShow("second");
      await tick();
      const first = list().children[0] as HTMLElement;
      const second = list().children[1] as HTMLElement;
      const instance = controller();
      if (reconnect) instance.disconnect();
      first.remove();
      await tick();
      if (reconnect) {
        instance.itemTargetConnected(second);
        instance.connect();
      }
      list().append(first);
      await tick();
      instance.maxValue = 1;
      instance.maxValueChanged();
      expect(second.getAttribute("data-state")).toBe("leaving");
      expect(first.getAttribute("data-state")).not.toBe("leaving");
    },
  );

  it("does not adopt an arriving item already leaving", async () => {
    await remount({ duration: 0, max: 0 });
    const toast = document.createElement("li");
    toast.setAttribute("data-stimeo--toast-target", "item");
    toast.dataset.state = "leaving";
    list().append(toast);
    controller().itemTargetConnected(toast);
    expect(toast.dataset.state).toBe("leaving");
  });

  it("does not revive a toast marked leaving before its entry frame", async () => {
    await remount({ duration: 0, max: 0 });
    vi.useFakeTimers();
    const toast = showArmed("Leaving");
    toast.dataset.state = "leaving";
    await vi.advanceTimersByTimeAsync(30);
    expect(toast.dataset.state).toBe("leaving");
  });

  it("leaves a departing toast's pause hook unchanged when duration changes", async () => {
    await remount({ duration: 10000, max: 0 });
    vi.useFakeTimers();
    const toast = showArmed("Leaving");
    toast.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(toast.getAttribute("data-paused")).toBe("true");
    toast.style.transitionProperty = "opacity";
    toast.style.transitionDuration = "0.1s";
    dismissButton(toast)?.click();
    // The pass the dismissal queues runs before Stimulus delivers the write below, so
    // the hook that pass leaves is the one the change must keep.
    await flushMicrotasks();
    const hook = toast.getAttribute("data-paused");
    expect(hook).toBeNull();
    await declareDuration(0);
    expect(toast.getAttribute("data-paused")).toBe(hook);
  });

  it("keeps a hover hold while the pointer moves within one toast", async () => {
    await remount({ duration: 100, max: 0 });
    vi.useFakeTimers();
    const toast = showArmed("Held");
    const button = dismissButton(toast) as HTMLButtonElement;
    const label = message(toast) as HTMLElement;
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }));
    button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: label }));
    await vi.advanceTimersByTimeAsync(200);
    expect(toast.isConnected).toBe(true);
    expect(toast.getAttribute("data-paused")).toBe("true");
  });

  it("ignores text-node clicks and itemless pointer transitions", async () => {
    await remount({ duration: 0, max: 0 });
    const toast = showArmed("Keep");
    const text = document.createTextNode("Click");
    toast.append(text);
    expect(() => text.dispatchEvent(new MouseEvent("click", { bubbles: true }))).not.toThrow();
    expect(() =>
      list().dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: toast })),
    ).not.toThrow();
    expect(toast.isConnected).toBe(true);
  });

  it("leaves show inert when the list or template target is missing", async () => {
    await remount({ duration: 0, max: 0 });
    root().querySelector("template")?.remove();
    await tick();
    expect(() => triggerShow("No template")).not.toThrow();
    expect(list().children).toHaveLength(0);
    list().remove();
    expect(() => triggerShow("No list")).not.toThrow();
  });

  it("releases delegated actions when the current list target disconnects", async () => {
    await remount({ duration: 0, max: 0 });
    const toast = showArmed("Keep");
    controller().listTargetDisconnected(list());
    dismissButton(toast)?.click();
    expect(toast.isConnected).toBe(true);
  });

  it("uses the current target for an event dispatched by a text node", async () => {
    await remount({ duration: 10000, max: 0 });
    const toast = showArmed("Hold");
    const text = document.createTextNode("text");
    toast.append(text);
    toast.addEventListener("customhold", (event) => controller().pause(event));
    text.dispatchEvent(new Event("customhold", { bubbles: true }));
    expect(toast.getAttribute("data-paused")).toBe("true");
  });

  it("does not consume Escape from an item outside its list", async () => {
    await remount({ duration: 0, max: 0 });
    const external = document.createElement("li");
    external.setAttribute("data-stimeo--toast-target", "item");
    external.tabIndex = -1;
    document.body.append(external);
    external.addEventListener("keydown", (event) => controller().onKeydown(event));
    const event = pressKey(external, "Escape");
    expect(event.defaultPrevented).toBe(false);
    expect(external.isConnected).toBe(true);
  });

  it("does not remove a toast that leaves the list while its exit transition runs", async () => {
    await remount({ duration: 0, max: 0 });
    vi.useFakeTimers();
    const toast = showArmed("Move");
    toast.style.transitionProperty = "opacity";
    toast.style.transitionDuration = "0.1s";
    dismissButton(toast)?.click();
    document.body.append(toast);
    await vi.advanceTimersByTimeAsync(150);
    expect(toast.isConnected).toBe(true);
    expect(toast.parentElement).toBe(document.body);
  });

  it("does not schedule a second exit when a leaving toast is dismissed again", async () => {
    await remount({ duration: 0, max: 0 });
    vi.useFakeTimers();
    const toast = showArmed("Once");
    toast.style.transitionProperty = "opacity";
    toast.style.transitionDuration = "0.1s";
    dismissButton(toast)?.click();
    const pending = vi.getTimerCount();
    dismissButton(toast)?.click();
    expect(vi.getTimerCount()).toBe(pending);
    await vi.advanceTimersByTimeAsync(150);
    expect(toast.isConnected).toBe(false);
  });

  it("connects safely before its list target exists", async () => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = '<div data-controller="stimeo--toast"></div>';
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      application = Application.start();
      application.register("stimeo--toast", ToastController);
      await tick();
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  it("dismisses by arrival order after prepends and same-instance reconnects", async () => {
    await remount({ duration: 0, max: 0 });
    const first = showArmed("First");
    const second = showArmed("Second");
    list().prepend(second);
    const instance = controller();
    instance.disconnect();
    instance.itemTargetConnected(second);
    instance.itemTargetConnected(first);
    instance.connect();
    instance.maxValue = 1;
    instance.maxValueChanged();
    expect(first.isConnected).toBe(false);
    expect(second.isConnected).toBe(true);
  });

  it("dismisses the oldest arrival while protecting a newly prepended toast", async () => {
    await remount({ duration: 0, max: 2 });
    const first = showArmed("First");
    const second = showArmed("Second");
    list().prepend(second);
    const third = showArmed("Third");
    expect(first.isConnected).toBe(false);
    expect(second.isConnected).toBe(true);
    expect(third.isConnected).toBe(true);
  });

  it("starts empty with no elements inside the list", () => {
    expect(list().children.length).toBe(0);
  });

  it("clones a listitem with a nested status region when show is dispatched", () => {
    triggerShow("Success notification");

    const toast = item();
    expect(list().children.length).toBe(1);
    expect(toast.getAttribute("role")).toBeNull();
    expect(message(toast)?.getAttribute("role")).toBe("status");
    expect(message(toast)?.textContent).toBe("Success notification");
    expect(dismissButton(toast)).not.toBeNull();
  });

  it("exposes each polite message after its own status region is present", () => {
    vi.useFakeTimers();
    disableAutoDismiss();
    const shown: string[] = [];
    root().addEventListener("stimeo--toast:show", (event) => {
      const toast = (event as CustomEvent<{ item: HTMLElement }>).detail.item;
      shown.push(message(toast)?.textContent ?? "");
    });
    const first = showArmed("Saved");
    const firstText = message(first)?.firstElementChild;
    expect(firstText?.getAttribute("aria-hidden")).toBe("true");
    vi.advanceTimersByTime(100);
    const second = showArmed("Saved");
    const secondText = message(second)?.firstElementChild;
    expect(shown).toEqual(["Saved", "Saved"]);
    expect(list().hasAttribute("aria-live")).toBe(false);
    vi.advanceTimersByTime(49);
    expect(firstText?.getAttribute("aria-hidden")).toBe("true");
    vi.advanceTimersByTime(1);
    expect(firstText?.getAttribute("aria-hidden")).toBeNull();
    expect(secondText?.getAttribute("aria-hidden")).toBe("true");
    vi.advanceTimersByTime(100);
    expect(secondText?.getAttribute("aria-hidden")).toBeNull();
    expect(shown).toEqual(["Saved", "Saved"]);
  });

  it("keeps an alert immediate and preserves a server-rendered status", () => {
    vi.useFakeTimers();
    triggerShow("Urgent", "alert");
    expect(message(item())?.innerHTML).toBe("Urgent");
    const fromServer = document.createElement("li");
    fromServer.setAttribute("data-stimeo--toast-target", "item");
    fromServer.innerHTML =
      '<span role="status" data-toast-slot="message"><b aria-hidden="true">Icon</b>Done</span>';
    const authored = fromServer.innerHTML;
    list().append(fromServer);
    controller().itemTargetConnected(fromServer);
    vi.advanceTimersByTime(150);
    expect(fromServer.innerHTML).toBe(authored);
  });

  it("keeps a departing polite message out of the live region during its exit transition", () => {
    vi.useFakeTimers();
    const toast = showArmed("Closing");
    const text = message(toast)?.firstElementChild;
    toast.style.transitionDuration = "500ms";
    dismissButtonOf(toast).click();
    expect(toast.dataset.state).toBe("leaving");
    vi.advanceTimersByTime(150);
    expect(text?.getAttribute("aria-hidden")).toBe("true");
    expect(toast.isConnected).toBe(true);
  });

  it("releases a pending message when disconnected and leaves it readable on reconnect", async () => {
    vi.useFakeTimers();
    disableAutoDismiss();
    const toast = showArmed("Interrupted");
    const text = message(toast)?.firstElementChild;
    expect(text?.getAttribute("aria-hidden")).toBe("true");
    root().removeAttribute("data-controller");
    await settle();
    expect(text?.getAttribute("aria-hidden")).toBeNull();
    text?.setAttribute("aria-hidden", "true");
    root().setAttribute("data-controller", "stimeo--toast");
    await settle();
    vi.advanceTimersByTime(500);
    expect(text?.getAttribute("aria-hidden")).toBe("true");
  });

  it("returns pending text when the toast stops being an item", async () => {
    vi.useFakeTimers();
    const toast = showArmed("Retained content");
    await settle();
    const text = message(toast)?.firstElementChild;
    toast.removeAttribute("data-stimeo--toast-target");
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    expect(text?.getAttribute("aria-hidden")).toBeNull();
    text?.setAttribute("aria-hidden", "true");
    vi.advanceTimersByTime(500);
    expect(text?.getAttribute("aria-hidden")).toBe("true");
  });

  it("exposes a cached pending message on restore without replaying show or its delay", async () => {
    vi.useFakeTimers();
    disableAutoDismiss();
    const original = showArmed("Cached");
    expect(message(original)?.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    const copy = root().cloneNode(true) as HTMLElement;
    const shown = vi.fn();
    copy.addEventListener("stimeo--toast:show", shown);
    root().replaceWith(copy);
    await settle();
    const text = message(item())?.firstElementChild;
    expect(text?.getAttribute("aria-hidden")).toBeNull();
    text?.setAttribute("aria-hidden", "true");
    vi.advanceTimersByTime(500);
    expect(text?.getAttribute("aria-hidden")).toBe("true");
    expect(shown).not.toHaveBeenCalled();
  });

  it("leaves replaced content, transferred text and an authored visibility change alone", () => {
    vi.useFakeTimers();
    const changed = showArmed("Edited");
    const changedText = message(changed)?.firstElementChild;
    changedText?.setAttribute("aria-hidden", "false");
    const replaced = showArmed("Replaced");
    const slot = message(replaced);
    const oldText = slot?.firstElementChild;
    if (!slot || !oldText) throw new Error("Missing pending text");
    document.body.append(oldText);
    slot.innerHTML = '<b aria-hidden="true">Private</b>Current';
    vi.advanceTimersByTime(150);
    expect(changedText?.getAttribute("aria-hidden")).toBe("false");
    expect(slot.innerHTML).toBe('<b aria-hidden="true">Private</b>Current');
    expect(oldText.getAttribute("aria-hidden")).toBe("true");
  });

  it("respects a consumer taking over the pending text's visibility", () => {
    vi.useFakeTimers();
    const toast = showArmed("Private");
    const text = message(toast)?.firstElementChild;
    text?.removeAttribute("data-stimeo-toast-pending-text");
    vi.advanceTimersByTime(150);
    expect(text?.getAttribute("aria-hidden")).toBe("true");
  });

  it("restores pending markup on a retained item whose original message was already exposed", async () => {
    vi.useFakeTimers();
    disableAutoDismiss();
    const toast = showArmed("Retained");
    const slot = message(toast);
    const copy = slot?.firstElementChild?.cloneNode(true);
    if (!slot || !copy) throw new Error("Missing pending text");
    await vi.advanceTimersByTimeAsync(150);
    expect(slot.firstElementChild?.hasAttribute("aria-hidden")).toBe(false);
    root().removeAttribute("data-controller");
    await settle();
    slot.replaceChildren(copy);
    root().setAttribute("data-controller", "stimeo--toast");
    await settle();
    expect(slot.firstElementChild?.getAttribute("aria-hidden")).toBeNull();
  });

  it("cancels an immediate dismissal's reveal before intake and accepts the same item again", async () => {
    vi.useFakeTimers();
    const start = vi.getTimerCount();
    triggerShow("Returned");
    const toast = item();
    expect(vi.getTimerCount()).toBe(start + 1);
    dismissButtonOf(toast).click();
    expect(toast.isConnected).toBe(false);
    expect(vi.getTimerCount()).toBe(start);
    await settle();
    toast.removeAttribute("data-state");
    list().append(toast);
    await settle();
    expect(message(toast)?.firstElementChild?.getAttribute("aria-hidden")).toBeNull();
  });

  it("leaves a message slot adopted elsewhere untouched when its deadline arrives", () => {
    vi.useFakeTimers();
    const source = showArmed("Moved");
    const slot = message(source);
    if (!slot) throw new Error("Missing message slot");
    document.body.append(slot);
    vi.advanceTimersByTime(150);
    expect(slot.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps the pending deadline with a list during demotion and promotion", async () => {
    vi.useFakeTimers();
    disableAutoDismiss();
    const toast = showArmed("Waiting");
    const text = message(toast)?.firstElementChild;
    await settle();
    vi.advanceTimersByTime(50);
    const first = list().cloneNode(false) as HTMLElement;
    list().before(first);
    await settle();
    vi.advanceTimersByTime(500);
    expect(text?.getAttribute("aria-hidden")).toBe("true");
    first.remove();
    await settle();
    vi.advanceTimersByTime(99);
    expect(text?.getAttribute("aria-hidden")).toBe("true");
    vi.advanceTimersByTime(1);
    expect(text?.getAttribute("aria-hidden")).toBeNull();
  });

  // The toast is the template's one element, carrying "item" itself: a wrapper
  // around it would be what the list holds and what a dismissal takes back, so
  // it is refused rather than shown under the wrong node.
  it("shows nothing when the template's one element is not the item", () => {
    const template = requireElement<HTMLTemplateElement>(
      "template[data-stimeo--toast-target='template']",
    );
    const wrapper = document.createElement("div");
    wrapper.append(...template.content.childNodes);
    template.content.append(wrapper);

    triggerShow("Success notification");

    expect(list().children.length).toBe(0);
  });

  it("shows nothing when a second element stands beside the item", () => {
    const template = requireElement<HTMLTemplateElement>(
      "template[data-stimeo--toast-target='template']",
    );
    template.content.append(document.createElement("hr"));

    triggerShow("Success notification");

    expect(list().children.length).toBe(0);
  });

  // The message slot is where the wording goes; a template without one would
  // otherwise append a toast that says nothing at all.
  it("shows nothing when the template's item has no message slot", () => {
    const template = requireElement<HTMLTemplateElement>(
      "template[data-stimeo--toast-target='template']",
    );
    template.content
      .querySelector<HTMLElement>("[data-toast-slot='message']")
      ?.removeAttribute("data-toast-slot");

    triggerShow("Success notification");

    expect(list().children.length).toBe(0);
  });

  it("applies status or alert to the nested live region", () => {
    triggerShow("Emergency alert", "alert");

    expect(message(item())?.getAttribute("role")).toBe("alert");
  });

  it("runs the attribute-only show action through Stimulus", () => {
    requireElement<HTMLButtonElement>("#show-trigger").click();

    expect(message(item())?.textContent).toBe("Param notification");
    expect(message(item())?.getAttribute("role")).toBe("alert");
  });

  it("prefers action params over event detail", () => {
    const event = Object.assign(
      new CustomEvent("show", { detail: { message: "Detail notification", type: "status" } }),
      { params: { message: "Param notification", type: "alert" } },
    );
    controller().show(event);

    expect(message(item())?.textContent).toBe("Param notification");
    expect(message(item())?.getAttribute("role")).toBe("alert");
  });

  it("rejects a missing or non-string message and normalizes an invalid type to status", () => {
    controller().show(new CustomEvent("show", { detail: {} }));
    controller().show(new CustomEvent("show", { detail: { message: 42 } }));
    expect(list().children.length).toBe(0);

    controller().show(
      new CustomEvent("show", { detail: { message: "Normalized notification", type: "urgent" } }),
    );
    expect(message(item())?.getAttribute("role")).toBe("status");
  });

  it("dispatches show with the appended item", () => {
    const listener = vi.fn();
    root().addEventListener("stimeo--toast:show", listener);

    triggerShow("Event notification");

    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0]?.[0]).toMatchObject({ detail: { item: item() } });
  });

  it("uses duration 0 and max 3 when Values are omitted", async () => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = markup({ includeValues: false });
    application = Application.start();
    application.register("stimeo--toast", ToastController);
    await tick();

    expect(controller().durationValue).toBe(0);
    expect(controller().maxValue).toBe(3);
    for (let index = 1; index <= 4; index++) showArmed(`Notification ${index}`);
    expect(list().children.length).toBe(3);
    expect(message(list().firstElementChild as HTMLElement)?.textContent).toBe("Notification 2");
  });

  it("limits items to max by removing the oldest first", () => {
    showArmed("First notification");
    showArmed("Second notification");
    showArmed("Third notification");

    expect(list().children.length).toBe(2);
    expect(message(list().firstElementChild as HTMLElement)?.textContent).toBe(
      "Second notification",
    );
  });

  it.each([0, -1])("treats a max of %i as no limit", (max) => {
    controller().maxValue = max;
    controller().maxValueChanged();
    const dismissListener = vi.fn();
    root().addEventListener("stimeo--toast:dismiss", dismissListener);

    for (const text of ["A", "B", "C", "D"]) showArmed(text);

    expect(shownNames()).toEqual(["A", "B", "C", "D"]);
    expect(dismissListener).not.toHaveBeenCalled();
  });

  it("treats a max that is not a number as no limit", async () => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = markup().replace(
      'data-stimeo--toast-max-value="2"',
      'data-stimeo--toast-max-value="abc"',
    );
    application = Application.start();
    application.register("stimeo--toast", ToastController);
    await tick();
    const dismissed = recordDismissals();

    for (const text of ["A", "B", "C", "D"]) showArmed(text);

    expect(shownNames()).toEqual(["A", "B", "C", "D"]);
    expect(dismissed).toEqual([]);
  });

  // --- the cap and a held toast ----------------------------------------------

  it("reports a toast the cap removes with reason 'limit'", () => {
    const dismissed = recordDismissals();
    showArmed("A");
    showArmed("B");
    showArmed("C");

    expect(dismissed).toEqual(["limit A"]);
    expect(shownNames()).toEqual(["B", "C"]);
  });

  it.each([
    ["a toast arrives past the cap", () => showArmed("C")],
    [
      "max is lowered below the count",
      () => {
        controller().maxValue = 1;
        controller().maxValueChanged();
      },
    ],
  ])("passes over the oldest toast while focus holds it when %s", (_label, overflow) => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    showArmed("B");
    focusIn(a);

    // Taking the held toast away would take the focused control with it, so the cap
    // falls on the oldest toast nothing holds, on either path.
    overflow();

    expect(dismissed).toEqual(["limit B"]);
    expect(a.isConnected).toBe(true);
  });

  it("passes over a toast the pointer is over", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    showArmed("B");
    a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));

    showArmed("C");

    expect(dismissed).toEqual(["limit B"]);
    expect(shownNames()).toEqual(["A", "C"]);
  });

  it("holds a toast that never auto-dismisses against the cap, without marking it paused", async () => {
    await remount({ duration: 0 });
    const dismissed = recordDismissals();
    const a = showArmed("A");
    showArmed("B");
    focusIn(a);

    // No timer runs, so none is paused: the hook stays off while the hold still counts.
    expect(a.hasAttribute("data-paused")).toBe(false);
    showArmed("C");

    expect(dismissed).toEqual(["limit B"]);
    expect(shownNames()).toEqual(["A", "C"]);
  });

  it("keeps the arrival past the cap while every other toast is held", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    focusIn(a);
    b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));

    showArmed("C");

    expect(dismissed).toEqual([]);
    expect(shownNames()).toEqual(["A", "B", "C"]);
  });

  it("applies the cap again with reason 'limit' once the last hold on a toast is released", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    focusIn(a);
    a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    showArmed("C");
    await settle();

    // Focus still holds A after the pointer leaves it, so the list stays over the cap.
    a.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    await flushMicrotasks();
    expect(dismissed).toEqual([]);

    focusOut(a, document.body);
    await flushMicrotasks();
    expect(dismissed).toEqual(["limit A"]);
    expect(shownNames()).toEqual(["B", "C"]);
  });

  it("applies nothing again for a release on a toast nothing held", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    focusIn(a);
    b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    const c = showArmed("C");
    await settle();

    // A pointer that never entered the arrival cannot release it, so the arrival keeps
    // the place it was shown in.
    c.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    await flushMicrotasks();

    expect(dismissed).toEqual([]);
    expect(shownNames()).toEqual(["A", "B", "C"]);
  });

  it("spares the toast focus moves into when the cap is applied again", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    focusIn(a);
    b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    controller().maxValue = 1;
    controller().maxValueChanged();
    await settle();
    const c = showArmed("C");
    await settle();
    expect(shownNames()).toEqual(["A", "B", "C"]);

    // Focus goes from A straight to C's button. The release of A arrives before C's own
    // focusin, so C is passed over by name rather than by a hold it has yet to get.
    focusOut(dismissButtonOf(a), dismissButtonOf(c));
    await flushMicrotasks();

    expect(dismissed).toEqual(["limit A"]);
    expect(shownNames()).toEqual(["B", "C"]);
  });

  it.each([
    ["moves", (toast: HTMLElement) => list().appendChild(toast), ["limit A"]],
    ["removes", (toast: HTMLElement) => toast.remove(), []],
  ] as const)(
    "applies the cap only after the release, so a caller that %s the focused toast finishes first",
    async (_label, operate, afterwards) => {
      vi.useFakeTimers();
      const dismissed = recordDismissals();
      const a = showArmed("A");
      const b = showArmed("B");
      focusIn(a);
      b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
      controller().maxValue = 1;
      controller().maxValueChanged();
      await settle();

      // An engine takes a focused node out with a `focusout` while the node is still in
      // place, and carries on with the caller's operation only after that event returns.
      focusOut(dismissButtonOf(a), null);
      expect(a.parentNode).toBe(list());
      operate(a);
      expect(dismissed).toEqual([]);

      await flushMicrotasks();
      expect(dismissed).toEqual([...afterwards]);
      expect(a.parentNode).toBeNull();
      expect(shownNames()).toEqual(["B"]);
    },
  );

  it("spares a toast only in the pass that follows the move into it", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    focusIn(a);
    b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    controller().maxValue = 1;
    controller().maxValueChanged();
    await settle();
    const c = showArmed("C");
    await settle();
    focusOut(dismissButtonOf(a), dismissButtonOf(c));
    await flushMicrotasks();
    expect(dismissed).toEqual(["limit A"]);

    // The pointer then comes and goes over C: the pass that release starts spares nothing.
    c.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    c.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    await flushMicrotasks();

    expect(dismissed).toEqual(["limit A", "limit C"]);
  });

  it("drops the pending pass of the limit when the controller disconnects", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    focusIn(a);
    b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    showArmed("C");
    await settle();

    focusOut(a, document.body);
    turnOff();
    await flushMicrotasks();

    expect(dismissed).toEqual([]);
  });

  it("runs no pass of the limit queued before a reconnect on the next connection", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    const button = dismissButtonOf(a);
    button.focus();
    b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    const c = showArmed("C");
    await settle();
    expect(shownNames()).toEqual(["A", "B", "C"]);

    // The pointer leaves B, which queues a pass of the limit, and in the same task the
    // same instance disconnects and connects again. That connection applies no limit of
    // its own, and the pass queued before it does not run on it.
    b.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    turnOff();
    for (const toast of Array.from(list().children)) {
      controller().itemTargetConnected(toast as HTMLElement);
    }
    controller().connect();
    await flushMicrotasks();

    expect(dismissed).toEqual([]);
    expect([a.isConnected, b.isConnected, c.isConnected]).toEqual([true, true, true]);
    expect(document.activeElement).toBe(button);
  });

  it("applies the limit again when a toast something holds is dismissed", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    focusIn(b);
    controller().maxValue = 1;
    controller().maxValueChanged();
    await settle();
    showArmed("C");
    await settle();
    expect(shownNames()).toEqual(["A", "B", "C"]);

    // B's holds leave with it, so the list is held over the limit by A alone.
    dismissButtonOf(b).click();
    await flushMicrotasks();

    expect(dismissed).toEqual(["user B", "limit C"]);
    expect(shownNames()).toEqual(["A"]);
  });

  it("applies the limit again when a script takes out a toast something holds", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    controller().maxValue = 1;
    controller().maxValueChanged();
    await settle();
    showArmed("C");
    await settle();
    expect(shownNames()).toEqual(["A", "B", "C"]);

    b.remove();
    controller().itemTargetDisconnected(b);
    await flushMicrotasks();

    expect(dismissed).toEqual(["limit C"]);
    expect(shownNames()).toEqual(["A"]);
  });

  it("keeps a held toast's hold and banked time across a duration switched off and on", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    vi.advanceTimersByTime(50);
    focusIn(a); // banks the 150 ms left of the 200 ms the toast was given
    expect(a.getAttribute("data-paused")).toBe("true");

    await declareDuration(0);
    expect(a.getAttribute("data-paused")).toBe("true");
    await declareDuration(500);
    expect(a.getAttribute("data-paused")).toBe("true");
    vi.advanceTimersByTime(5_000);
    expect(a.isConnected).toBe(true);

    focusOut(a, document.body);
    expect(a.hasAttribute("data-paused")).toBe(false);
    vi.advanceTimersByTime(149);
    expect(dismissed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(dismissed).toEqual(["timeout A"]);
  });

  it("marks the timer paused when it is set on a toast the pointer reached first", () => {
    vi.useFakeTimers();
    triggerShow("A");
    const a = item();
    a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    expect(a.hasAttribute("data-paused")).toBe(false);

    controller().itemTargetConnected(a);
    expect(a.getAttribute("data-paused")).toBe("true");
    vi.advanceTimersByTime(5_000);
    expect(a.isConnected).toBe(true);

    a.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    expect(a.hasAttribute("data-paused")).toBe(false);
    vi.advanceTimersByTime(200);
    expect(a.isConnected).toBe(false);
  });

  /** Puts a toast in the list the way a restored snapshot brings one back, marks included. */
  const restoreToast = (text: string, marks: string): HTMLElement => {
    list().insertAdjacentHTML(
      "beforeend",
      `<li data-stimeo--toast-target="item" tabindex="0" ${marks}>
         <span role="status" data-toast-slot="message">${text}</span>
         <button type="button" data-toast-dismiss>Dismiss</button>
       </li>`,
    );
    return list().lastElementChild as HTMLElement;
  };

  it("drops a paused mark a restored toast carries when nothing holds it", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = restoreToast("A", 'data-state="visible" data-paused="true"');

    controller().itemTargetConnected(a);

    expect(a.hasAttribute("data-paused")).toBe(false);
    vi.advanceTimersByTime(200);
    expect(dismissed).toEqual(["timeout A"]);
  });

  it("marks a restored toast paused when focus is inside it as it is taken on", () => {
    vi.useFakeTimers();
    // Focus arrives while no controller listens, as it can before a restored page connects.
    turnOff();
    const a = restoreToast("A", 'data-state="visible"');
    const button = dismissButtonOf(a);
    button.focus();

    controller().itemTargetConnected(a);
    controller().connect();

    expect(a.getAttribute("data-paused")).toBe("true");
    vi.advanceTimersByTime(5_000);
    expect(a.isConnected).toBe(true);
  });

  it("counts only the toasts still shown against the cap", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    showArmed("B");
    a.style.transitionDuration = "100ms";
    dismissButtonOf(a).click();
    expect(a.dataset.state).toBe("leaving");

    // A is on its way out, so B and the arrival are the two the list shows.
    showArmed("C");

    expect(dismissed).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(dismissed).toEqual(["user A"]);
    expect(shownNames()).toEqual(["B", "C"]);
  });

  // --- a toast that moves within the list -----------------------------------

  /**
   * Replays what Stimulus reports for a move within the list: the item's target
   * disconnects and connects again in one batch, once the node already sits where it
   * went. The test makes both calls itself, synchronously, and leaves the node where it
   * is, as a `moveBefore` in place leaves it.
   */
  const reportMove = (toast: HTMLElement) => {
    controller().itemTargetDisconnected(toast);
    controller().itemTargetConnected(toast);
  };

  it("keeps the hold of a focused toast that moves within the list", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    showArmed("B");
    const button = dismissButtonOf(a);
    button.focus();
    expect(a.getAttribute("data-paused")).toBe("true");

    reportMove(a);
    showArmed("C");

    expect(dismissed).toEqual(["limit B"]);
    expect(a.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(a.getAttribute("data-paused")).toBe("true");
  });

  it("keeps the deadline and the shown state of a toast that moves within the list", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    // The entering frame has run by the time a person could move the toast.
    a.setAttribute("data-state", "visible");
    vi.advanceTimersByTime(150);

    reportMove(a);

    expect(a.dataset.state).toBe("visible");
    vi.advanceTimersByTime(50);
    expect(dismissed).toEqual(["timeout A"]);
  });

  /**
   * Holds every requested animation frame until a test paints, the way an engine runs
   * them once per frame; cancelling one drops it. `stale` lists the handles cancelled
   * when no frame was pending under them: one already run, or one already cancelled.
   */
  const stubFrames = () => {
    const frames = new Map<number, FrameRequestCallback>();
    const stale: number[] = [];
    let nextHandle = 1;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const handle = nextHandle++;
      frames.set(handle, callback);
      return handle;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
      if (!frames.delete(handle)) stale.push(handle);
    });
    return {
      stale: () => [...stale],
      pending: () => frames.size,
      paint: () => {
        const due = [...frames.values()];
        frames.clear();
        for (const callback of due) callback(0);
      },
    };
  };

  /**
   * Answers `:hover` for `toast` from `hovered`. This DOM-only environment has no pointer,
   * so the engine's answer is modelled. After a move an engine can go on answering from
   * before the move until the pointer moves again.
   */
  const stubHover = (toast: HTMLElement, hovered: () => boolean) => {
    const matches = toast.matches.bind(toast);
    vi.spyOn(toast, "matches").mockImplementation((selector: string) =>
      selector === ":hover" ? hovered() : matches(selector),
    );
  };

  /** Moves the pointer somewhere on the page, the way a person does. */
  const movePointer = () =>
    document.body.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));

  /**
   * Reports whether the controller is listening for the pointer to move: every
   * `pointermove` registration it makes on the document from here on, and whether one of
   * them is still live.
   */
  const watchPointerListener = () => {
    const signals: AbortSignal[] = [];
    const add = document.addEventListener.bind(document);
    vi.spyOn(document, "addEventListener").mockImplementation((type, listener, options) => {
      if (type === "pointermove" && typeof options === "object" && options.signal) {
        signals.push(options.signal);
      }
      add(type, listener, options);
    });
    return { listening: () => signals.some((signal) => !signal.aborted) };
  };

  const pointerOver = (toast: HTMLElement) =>
    toast.dispatchEvent(
      new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
    );

  it("keeps a hover hold a move leaves until the pointer moves, however many frames run", () => {
    vi.useFakeTimers();
    const frames = stubFrames();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    frames.paint(); // the entering frame
    pointerOver(a);
    stubHover(a, () => false);

    // A move fires no `mouseout`, and `:hover` may still answer from before it: the
    // reading says nothing about where the pointer is now.
    reportMove(a);
    frames.paint();
    frames.paint();
    frames.paint();
    vi.advanceTimersByTime(5_000);

    expect(a.getAttribute("data-paused")).toBe("true");
    expect(dismissed).toEqual([]);
  });

  it("lets a hover hold go once the pointer moves and the moved toast is not under it", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    pointerOver(a);
    pointerOver(b);
    showArmed("C");
    await settle();
    let hovered = true;
    stubHover(a, () => hovered);

    reportMove(a);
    hovered = false;
    movePointer();

    expect(a.hasAttribute("data-paused")).toBe(false);
    await flushMicrotasks();
    // The release applies the limit again, and A is the oldest toast nothing holds.
    expect(dismissed).toEqual(["limit A"]);
  });

  it("keeps the hover hold once the pointer moves over the moved toast", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    pointerOver(a);
    stubHover(a, () => true);

    reportMove(a);
    movePointer();
    vi.advanceTimersByTime(5_000);

    expect(a.getAttribute("data-paused")).toBe("true");
    expect(dismissed).toEqual([]);
  });

  it("reads hover on the first pointer movement for every toast moved before it", () => {
    vi.useFakeTimers();
    const a = showArmed("A");
    const b = showArmed("B");
    pointerOver(a);
    pointerOver(b);
    stubHover(a, () => false);
    stubHover(b, () => false);

    reportMove(a);
    reportMove(b);
    movePointer();

    expect(a.hasAttribute("data-paused")).toBe(false);
    expect(b.hasAttribute("data-paused")).toBe(false);
  });

  // The hover reader deliberately reenters teardown while a batch is being processed.
  it("does not read the remaining moved toasts after synchronous teardown", () => {
    vi.useFakeTimers();
    const a = showArmed("A");
    const b = showArmed("B");
    pointerOver(a);
    pointerOver(b);
    stubHover(a, () => true);
    stubHover(b, () => true);
    reportMove(a);
    reportMove(b);
    stubHover(a, () => {
      turnOff();
      return false;
    });
    const reads = vi.spyOn(b, "matches");
    reads.mockClear();
    movePointer();
    expect(reads).not.toHaveBeenCalledWith(":hover");
  });

  it("reads a moved toast's hover on the first pointer movement only", () => {
    vi.useFakeTimers();
    const watch = watchPointerListener();
    const a = showArmed("A");
    pointerOver(a);
    let hovered = true;
    stubHover(a, () => hovered);

    reportMove(a);
    expect(watch.listening()).toBe(true);
    movePointer();
    expect(watch.listening()).toBe(false);

    // Past the first movement the toast's own `mouseout` says when the pointer leaves.
    hovered = false;
    movePointer();
    expect(a.getAttribute("data-paused")).toBe("true");
  });

  it("reads a moved toast's hover on the first pointer movement after its move only", () => {
    vi.useFakeTimers();
    const a = showArmed("A");
    const b = showArmed("B");
    pointerOver(a);
    pointerOver(b);
    let aHovered = true;
    stubHover(a, () => aHovered);
    stubHover(b, () => true);
    reportMove(a);
    movePointer();

    // B moves later. The movement after that reads B; A is left to its own `mouseout`.
    aHovered = false;
    reportMove(b);
    movePointer();

    expect(a.getAttribute("data-paused")).toBe("true");
  });

  it("stops listening for the pointer when the controller disconnects", () => {
    vi.useFakeTimers();
    const watch = watchPointerListener();
    const a = showArmed("A");
    pointerOver(a);

    reportMove(a);
    expect(watch.listening()).toBe(true);
    turnOff();

    expect(watch.listening()).toBe(false);
  });

  it("stops listening for the pointer once no moved toast is left to read", () => {
    vi.useFakeTimers();
    const watch = watchPointerListener();
    const a = showArmed("A");
    const b = showArmed("B");
    pointerOver(a);
    pointerOver(b);
    reportMove(a);
    reportMove(b);

    dismissButtonOf(a).click();
    expect(watch.listening()).toBe(true);
    dismissButtonOf(b).click();

    expect(watch.listening()).toBe(false);
  });

  it("forgets moves from before a reconnect", () => {
    vi.useFakeTimers();
    const a = showArmed("A");
    pointerOver(a);
    reportMove(a);
    turnOff();
    controller().itemTargetConnected(a);
    controller().connect();
    pointerOver(a);
    stubHover(a, () => false);

    // Only B moves on this connection, so the pointer movement reads A's hover no more.
    const b = showArmed("B");
    pointerOver(b);
    reportMove(b);
    movePointer();

    expect(a.getAttribute("data-paused")).toBe("true");
  });

  it("lets go of a focus hold once focus is no longer in a moved toast", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    showArmed("B");
    // Held by a focusin while focus itself rests elsewhere: an engine that ends focus
    // on removal without a focusout leaves exactly this behind.
    focusIn(a);
    expect(document.activeElement).not.toBe(dismissButtonOf(a));

    reportMove(a);
    showArmed("C");

    expect(dismissed).toEqual(["limit A"]);
  });

  it("forgets a toast that leaves the list, and takes it on anew when it comes back", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    vi.advanceTimersByTime(150);
    focusIn(a);
    expect(a.getAttribute("data-paused")).toBe("true");

    a.remove();
    controller().itemTargetDisconnected(a);
    expect(a.hasAttribute("data-paused")).toBe(false);
    vi.advanceTimersByTime(5_000);
    expect(dismissed).toEqual([]);

    // Back in the list it is a new arrival: a full deadline, and no hold carried over.
    list().appendChild(a);
    controller().itemTargetConnected(a);
    vi.advanceTimersByTime(199);
    expect(dismissed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(dismissed).toEqual(["timeout A"]);
  });

  it("takes every toast on anew after the controller reconnects", () => {
    vi.useFakeTimers();
    const a = showArmed("A");
    a.setAttribute("data-state", "visible");

    turnOff();
    controller().itemTargetConnected(a);
    controller().connect();

    expect(a.dataset.state).toBe("entering");
  });

  /** Puts the controller's element into another container, and lets Stimulus answer. */
  const moveRoot = async (onTheWay: () => void = () => {}) => {
    const host = root();
    const box = document.createElement("section");
    host.replaceWith(box);
    onTheWay();
    box.append(host);
    await flushMicrotasks();
    await flushMicrotasks();
  };

  describe("when the controller's element moves within the page", () => {
    /** A page whose clock runs from here on, with every toast its server rendered in the list. */
    const mountToasts = async (names: readonly string[], options: { duration?: number } = {}) => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = markup({ duration: 1_000, max: 0, ...options });
      list().innerHTML = names
        .map(
          (name) => `<li id="${name}" data-stimeo--toast-target="item">
            <span data-toast-slot="message">${name}</span>
            <button type="button" data-toast-dismiss>Dismiss</button>
          </li>`,
        )
        .join("");
      vi.useFakeTimers();
      application = Application.start();
      application.register("stimeo--toast", ToastController);
      await vi.advanceTimersByTimeAsync(20);
      return names.map((name) => requireElement<HTMLElement>(`#${name}`)) as [
        HTMLElement,
        ...HTMLElement[],
      ];
    };

    it("lets the time a toast has left run on", async () => {
      const [a] = await mountToasts(["A"]);
      const dismissed = recordDismissals();
      const changed: (string | null)[] = [];
      vi.advanceTimersByTime(580);
      expect(a.dataset.state).toBe("visible");
      const observer = new MutationObserver((records) => {
        for (const { attributeName, oldValue } of records) {
          if (a.getAttribute(attributeName ?? "") !== oldValue) changed.push(attributeName);
        }
      });
      observer.observe(a, { attributes: true, attributeOldValue: true });

      await moveRoot();

      vi.advanceTimersByTime(399);
      await flushMicrotasks();
      expect(changed).toEqual([]);
      expect(dismissed).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(dismissed).toEqual(["timeout A"]);
      observer.disconnect();
    });

    it("keeps a toast the pointer holds, with the time it had left", async () => {
      const [a] = await mountToasts(["A"]);
      const dismissed = recordDismissals();
      vi.advanceTimersByTime(580);
      pointerOver(a);
      stubHover(a, () => false);

      await moveRoot();
      vi.advanceTimersByTime(5_000);
      expect(a.getAttribute("data-paused")).toBe("true");
      expect(dismissed).toEqual([]);

      // No `mouseout` reaches a node that moved; the pointer's next movement answers for it.
      movePointer();
      expect(a.hasAttribute("data-paused")).toBe(false);
      vi.advanceTimersByTime(399);
      expect(dismissed).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(dismissed).toEqual(["timeout A"]);
    });

    it("lets a toast that is leaving go on, and reports it once", async () => {
      const [a] = await mountToasts(["A"]);
      const dismissed = recordDismissals();
      a.style.transitionDuration = "300ms";
      dismissButtonOf(a).click();
      vi.advanceTimersByTime(100);

      await moveRoot();
      expect(a.dataset.state).toBe("leaving");
      expect(a.inert).toBe(true);
      expect(dismissed).toEqual([]);

      vi.advanceTimersByTime(200);
      expect(dismissed).toEqual(["user A"]);
      expect(a.isConnected).toBe(false);
    });

    it("takes no toast away, however many the list holds past the limit", async () => {
      await mountToasts(["A", "B", "C"]);
      const dismissed = recordDismissals();
      dismissButtonOf(requireElement<HTMLElement>("#A")).focus();
      pointerOver(requireElement<HTMLElement>("#B"));
      controller().maxValue = 1;
      await flushMicrotasks();
      expect(dismissed).toEqual(["limit C"]);
      triggerShow("D");
      await flushMicrotasks();

      await moveRoot();

      expect(shownNames()).toEqual(["A", "B", "D"]);
      expect(dismissed).toEqual(["limit C"]);
    });

    it("arms no timer for a toast that was taken on without one", async () => {
      await mountToasts(["A"], { duration: 0 });
      const dismissed = recordDismissals();
      root().setAttribute("data-stimeo--toast-duration-value", "300");

      await moveRoot();
      vi.advanceTimersByTime(5_000);

      expect(dismissed).toEqual([]);
    });

    it("writes a state again that went missing on the way", async () => {
      const [a] = await mountToasts(["A"]);

      await moveRoot(() => a.removeAttribute("data-state"));

      expect(a.dataset.state).toBe("visible");
    });

    it("lets go of a toast that left the list on the way", async () => {
      const b = (await mountToasts(["A", "B"]))[1] as HTMLElement;
      const dismissed = recordDismissals();

      await moveRoot(() => b.remove());
      vi.advanceTimersByTime(980);
      expect(dismissed).toEqual(["timeout A"]);
      list().append(b);
      await flushMicrotasks();
      vi.advanceTimersByTime(999);
      expect(dismissed).toEqual(["timeout A"]);
      vi.advanceTimersByTime(1);
      expect(dismissed).toEqual(["timeout A", "timeout B"]);
    });

    it.each([
      ["left the page and came back", "", () => vi.advanceTimersByTimeAsync(0)],
      ["was carried to the next page", "data-turbo-permanent", flushMicrotasks],
    ])("gives a toast its whole time once the element %s", async (_, attribute, away) => {
      await mountToasts(["A"]);
      const dismissed = recordDismissals();
      if (attribute) root().setAttribute(attribute, "");
      vi.advanceTimersByTime(580);
      const host = root();

      host.remove();
      await away();
      document.body.append(host);
      await flushMicrotasks();
      await flushMicrotasks();

      vi.advanceTimersByTime(999);
      expect(dismissed).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(dismissed).toEqual(["timeout A"]);
    });
  });

  it("takes no further toast away once a listener of the first unloads the controller", () => {
    vi.useFakeTimers();
    controller().maxValue = 0;
    controller().maxValueChanged();
    for (const name of ["A", "B", "C"]) showArmed(name);
    root().addEventListener("stimeo--toast:dismiss", () => application.unload("stimeo--toast"), {
      once: true,
    });

    controller().maxValue = 1;
    controller().maxValueChanged();

    expect(shownNames()).toEqual(["B", "C"]);
  });

  it("evicts nothing when the same instance connects again over the limit", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    stubHover(a, () => true);
    a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    const button = dismissButtonOf(b);
    button.focus();
    const c = showArmed("C");
    expect(shownNames()).toEqual(["A", "B", "C"]);

    // Stimulus reports the toasts the list already holds one by one, before `connect()`.
    // Each is taken on with its holds and only the ones taken on count, so the toast kept
    // past the limit as it arrived stays, as it did before the reconnect.
    turnOff();
    for (const toast of Array.from(list().children)) {
      controller().itemTargetConnected(toast as HTMLElement);
    }
    controller().connect();

    expect(dismissed).toEqual([]);
    expect([a.isConnected, b.isConnected, c.isConnected]).toEqual([true, true, true]);
    expect(document.activeElement).toBe(button);
  });

  it.each([
    [
      "prepended",
      (a: HTMLElement): HTMLElement => {
        list().insertAdjacentHTML(
          "afterbegin",
          `<li data-stimeo--toast-target="item" tabindex="0">
             <span role="status" data-toast-slot="message">C</span>
             <button type="button" data-toast-dismiss>Dismiss</button>
           </li>`,
        );
        const c = list().firstElementChild as HTMLElement;
        controller().itemTargetConnected(c);
        expect(list().firstElementChild).not.toBe(a);
        return c;
      },
    ],
    [
      "moved to the front",
      (a: HTMLElement): HTMLElement => {
        const c = showArmed("C");
        list().insertBefore(c, a);
        reportMove(c);
        return c;
      },
    ],
  ] as const)(
    "evicts nothing when the same instance connects again with the spared toast %s",
    (_label, spare) => {
      vi.useFakeTimers();
      const dismissed = recordDismissals();
      const a = showArmed("A");
      const b = showArmed("B");
      stubHover(a, () => true);
      a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
      const button = dismissButtonOf(b);
      button.focus();
      const c = spare(a);
      expect(shownNames()).toEqual(["C", "A", "B"]);

      // Stimulus reports the toasts again in DOM order, the spared one first. A reconnect
      // of the same instance applies no limit, so nothing the list showed goes.
      turnOff();
      for (const toast of Array.from(list().children)) {
        controller().itemTargetConnected(toast as HTMLElement);
      }
      controller().connect();

      expect(dismissed).toEqual([]);
      expect(c.isConnected).toBe(true);
      expect(document.activeElement).toBe(button);
    },
  );

  it("counts only the toasts taken on when two arrive in one batch", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    for (const text of ["A", "B"]) {
      const toast = showArmed(text);
      stubHover(toast, () => true);
      toast.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
      );
    }
    // C and D enter the list in one batch, and Stimulus reports them one after the other.
    triggerShow("C");
    triggerShow("D");
    const [c, d] = Array.from(list().children).slice(2) as HTMLElement[];

    // When C is taken on the list is over the limit and D has not been reported yet: it is
    // neither counted nor taken away, and in its own turn it is the arrival C gives way to.
    controller().itemTargetConnected(c as HTMLElement);
    expect(dismissed).toEqual([]);
    controller().itemTargetConnected(d as HTMLElement);

    expect(dismissed).toEqual(["limit C"]);
    expect(d?.isConnected).toBe(true);
  });

  it("takes the toasts on one by one when the controller first connects, passing over the held one", async () => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = markup();
    const a = restoreToast("A", 'data-state="visible"');
    restoreToast("B", 'data-state="visible"');
    restoreToast("C", 'data-state="visible"');
    const button = dismissButtonOf(a);
    button.focus();
    const dismissed = recordDismissals();

    // Stimulus reports `max`, then each toast, before `connect()` runs.
    application = Application.start();
    application.register("stimeo--toast", ToastController);
    await tick();

    expect(dismissed).toEqual(["limit B"]);
    expect(a.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it("holds a fresh list to the limit once connect() has taken every toast on", async () => {
    const log: string[] = [];
    class Probe extends ToastController {
      override itemTargetConnected(element: HTMLElement): void {
        log.push(`take ${message(element)?.textContent}`);
        super.itemTargetConnected(element);
      }

      override connect(): void {
        log.push("connect");
        super.connect();
      }
    }
    disconnectAndStopApplication(application);
    document.body.innerHTML = markup();
    for (const text of ["A", "B", "C"]) restoreToast(text, 'data-state="visible"');
    root().addEventListener("stimeo--toast:dismiss", (event) => {
      const { item: toast, reason } = (event as CustomEvent<{ item: HTMLElement; reason: string }>)
        .detail;
      log.push(`${reason} ${message(toast)?.textContent}`);
    });

    application = Application.start();
    application.register("stimeo--toast", Probe);
    await tick();

    expect(log).toEqual(["take A", "take B", "take C", "connect", "limit A"]);
  });

  it.each(["appended", "prepended"] as const)(
    "evicts nothing when Stimulus connects the same instance again with max left to its default, the arrival %s",
    async (order) => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = markup({ includeValues: false });
      application = Application.start();
      application.register("stimeo--toast", ToastController);
      await tick();
      const dismissed = recordDismissals();
      const instance = controller();
      const take = (text: string, where: "beforeend" | "afterbegin" = "beforeend") => {
        list().insertAdjacentHTML(
          where,
          `<li data-stimeo--toast-target="item" tabindex="0">
             <span role="status" data-toast-slot="message">${text}</span>
             <button type="button" data-toast-dismiss>Dismiss</button>
           </li>`,
        );
        const toast = (
          where === "afterbegin" ? list().firstElementChild : list().lastElementChild
        ) as HTMLElement;
        instance.itemTargetConnected(toast);
        return toast;
      };
      const a = take("A");
      const b = take("B");
      const c = take("C");
      // Focus holds A, the pointer rests on B, and the page holds C through the public
      // `pause` action. D arrives past the default max and stays.
      const button = dismissButtonOf(a);
      button.focus();
      stubHover(b, () => true);
      b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
      c.addEventListener("app:hold", (event) => instance.pause(event));
      c.dispatchEvent(new CustomEvent("app:hold", { bubbles: true }));
      take("D", order === "appended" ? "beforeend" : "afterbegin");
      expect(list().children).toHaveLength(4);
      expect(dismissed).toEqual([]);

      // Taking the identifier off and putting it back reconnects the same instance, and
      // Stimulus reports the default of every Value the markup leaves out before connect().
      root().removeAttribute("data-controller");
      await tick();
      root().setAttribute("data-controller", "stimeo--toast");
      await tick();

      expect(controller()).toBe(instance);
      expect(dismissed).toEqual([]);
      expect(list().children).toHaveLength(4);
      expect(document.activeElement).toBe(button);
    },
  );

  it("keeps the list as it was on a same-instance reconnect after max changed while connected", async () => {
    await remount({ max: 3 });
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    const button = dismissButtonOf(a);
    button.focus();
    stubHover(b, () => true);
    b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    controller().maxValue = 1;
    controller().maxValueChanged();
    await settle();
    const c = showArmed("C");
    expect(shownNames()).toEqual(["A", "B", "C"]);

    // The list was held to this max while connected, so connecting again holds it to
    // nothing new.
    turnOff();
    for (const toast of Array.from(list().children)) {
      controller().itemTargetConnected(toast as HTMLElement);
    }
    controller().connect();

    expect(dismissed).toEqual([]);
    expect(c.isConnected).toBe(true);
  });

  it("holds the list to nothing new when max is written again as the same number while the same instance is away", async () => {
    await remount({ duration: 0, max: 2 });
    const dismissed = recordDismissals();
    const instance = controller();
    showArmed("A");
    showArmed("B");

    // Away, a toast comes in and `max` is written again in another spelling of the same
    // number; the reconnect finds the list held to that max already.
    root().removeAttribute("data-controller");
    await tick();
    list().insertAdjacentHTML(
      "beforeend",
      `<li data-stimeo--toast-target="item" tabindex="0">
         <span role="status" data-toast-slot="message">C</span>
         <button type="button" data-toast-dismiss>Dismiss</button>
       </li>`,
    );
    root().setAttribute("data-stimeo--toast-max-value", "02");
    await tick();
    root().setAttribute("data-controller", "stimeo--toast");
    await tick();

    expect(controller()).toBe(instance);
    expect(dismissed).toEqual([]);
    expect(shownNames()).toEqual(["A", "B", "C"]);
  });

  it("holds the list to a max that changed while the controller was away, on its next connect", async () => {
    await remount({ max: 3 });
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    for (const text of ["A", "B", "C"]) showArmed(text);

    turnOff();
    root().setAttribute("data-stimeo--toast-max-value", "1");
    controller().maxValueChanged();
    for (const toast of Array.from(list().children)) {
      controller().itemTargetConnected(toast as HTMLElement);
    }
    controller().connect();

    expect(dismissed).toEqual(["limit A", "limit B"]);
    expect(shownNames()).toEqual(["C"]);
  });

  it("ends within the limit when the controller first connects to more toasts than it allows", async () => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = markup();
    for (const text of ["A", "B", "C"]) restoreToast(text, 'data-state="visible"');
    const dismissed = recordDismissals();

    application = Application.start();
    application.register("stimeo--toast", ToastController);
    await tick();

    expect(dismissed).toEqual(["limit A"]);
    expect(shownNames()).toEqual(["B", "C"]);
  });

  it("holds a toast that focus is inside when the controller takes it on again", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    const b = showArmed("B");
    const button = dismissButtonOf(a);
    button.focus();

    // A reconnect drops every hold; taking the toasts on again reads focus back.
    turnOff();
    controller().itemTargetConnected(a);
    controller().itemTargetConnected(b);
    controller().connect();
    showArmed("C");

    expect(dismissed).toEqual(["limit B"]);
    expect(document.activeElement).toBe(button);
    expect(a.getAttribute("data-paused")).toBe("true");
  });

  it("holds a toast that reads as hovered as it is taken on, until the pointer moves off it", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    triggerShow("A");
    const a = item();
    let hovered = true;
    stubHover(a, () => hovered);

    controller().itemTargetConnected(a);
    expect(a.getAttribute("data-paused")).toBe("true");
    vi.advanceTimersByTime(5_000);
    expect(dismissed).toEqual([]);

    // The reading may date from before the toast came here, so the pointer confirms it.
    hovered = false;
    movePointer();
    expect(a.hasAttribute("data-paused")).toBe(false);
    vi.advanceTimersByTime(200);
    expect(dismissed).toEqual(["timeout A"]);
  });

  it("lets go of a toast whose item token is taken off in place", () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    a.setAttribute("data-state", "visible");

    // A morph that rewrites the target attribute leaves the node where it was, but it is
    // no longer a toast, so nothing here may dismiss it or count it.
    a.removeAttribute("data-stimeo--toast-target");
    controller().itemTargetDisconnected(a);
    vi.advanceTimersByTime(5_000);

    expect(dismissed).toEqual([]);
    expect(a.parentNode).toBe(list());
    showArmed("B");
    showArmed("C");
    expect(shownNames()).toEqual(["A", "B", "C"]);
  });

  it("writes no phase on a node whose item token is taken off before its entering frame", () => {
    vi.useFakeTimers();
    const frames = stubFrames();
    const a = showArmed("A");
    expect(a.dataset.state).toBe("entering");

    a.removeAttribute("data-stimeo--toast-target");
    controller().itemTargetDisconnected(a);
    frames.paint();

    expect(a.dataset.state).toBe("entering");
  });

  it("auto-dismisses and reports the timeout event detail", () => {
    vi.useFakeTimers();
    const listener = vi.fn();
    root().addEventListener("stimeo--toast:dismiss", listener);
    triggerShow("Auto dismiss notification");
    const toast = item();
    controller().itemTargetConnected(toast);

    vi.advanceTimersByTime(200);

    expect(list().children.length).toBe(0);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0]?.[0]).toMatchObject({
      detail: { item: toast, reason: "timeout" },
    });
  });

  it("leaves an event that resolves to no toast alone", () => {
    vi.useFakeTimers();
    triggerShow("Outside pause notification");
    const toast = item();
    controller().itemTargetConnected(toast);

    // `pause` / `resume` are declared actions, so a consumer may wire them to a
    // container: an event from outside any item names no toast to hold.
    const outside = root();
    controller().pause(new FocusEvent("focusin", { bubbles: true, relatedTarget: outside }));
    controller().resume(new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }));

    expect(toast.hasAttribute("data-paused")).toBe(false);
    vi.advanceTimersByTime(200);
    expect(list().children.length).toBe(0);
  });

  it("leaves an item target outside the list alone when the controller arms its toasts", async () => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = markup().replace(
      "<template",
      `<div id="stray" data-stimeo--toast-target="item" data-paused="true">Not a toast</div>
       <template`,
    );
    application = Application.start();
    application.register("stimeo--toast", ToastController);
    await tick();
    const stray = requireElement<HTMLElement>("#stray");

    controller().connect();

    expect(stray.getAttribute("data-paused")).toBe("true");
  });

  it("arms a toast the list already holds when the controller connects", () => {
    // The toast is appended without the target callback that arms it, so the
    // `connect()` below is what arms it: `connect()` scans the list for toasts
    // nothing is counting down yet.
    vi.useFakeTimers();
    triggerShow("Restored notification");
    const toast = item();

    controller().connect();
    vi.advanceTimersByTime(200);

    expect(toast.isConnected).toBe(false);
  });

  it("keeps a running deadline when the controller connects again", () => {
    // `connect()` stays idempotent: a second call while toasts are counting down
    // must not restart them from the full duration.
    vi.useFakeTimers();
    triggerShow("Reconnect notification");
    const toast = item();
    controller().itemTargetConnected(toast);
    vi.advanceTimersByTime(150);

    controller().connect();
    vi.advanceTimersByTime(50);

    expect(toast.isConnected).toBe(false);
  });

  it("pauses and resumes through delegated pointer events", () => {
    vi.useFakeTimers();
    triggerShow("Hover pause notification");
    const toast = item();
    controller().itemTargetConnected(toast);

    vi.advanceTimersByTime(50);
    toast.dispatchEvent(
      new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
    );
    expect(toast.getAttribute("data-paused")).toBe("true");
    vi.advanceTimersByTime(300);
    expect(list().children.length).toBe(1);

    toast.dispatchEvent(
      new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
    );
    expect(toast.hasAttribute("data-paused")).toBe(false);
    vi.advanceTimersByTime(149);
    expect(list().children.length).toBe(1);
    vi.advanceTimersByTime(1);
    expect(list().children.length).toBe(0);
  });

  it("pauses and resumes through delegated focus events", () => {
    vi.useFakeTimers();
    triggerShow("Focus pause notification");
    const toast = item();
    controller().itemTargetConnected(toast);

    toast.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: document.body }));
    expect(toast.getAttribute("data-paused")).toBe("true");
    vi.advanceTimersByTime(300);
    expect(list().children.length).toBe(1);

    toast.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }),
    );
    vi.advanceTimersByTime(200);
    expect(list().children.length).toBe(0);
  });

  it("stays paused until both pointer and focus have left", () => {
    vi.useFakeTimers();
    triggerShow("Combined pause notification");
    const toast = item();
    controller().itemTargetConnected(toast);

    toast.dispatchEvent(
      new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
    );
    toast.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: document.body }));
    toast.dispatchEvent(
      new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
    );
    vi.advanceTimersByTime(300);
    expect(toast.getAttribute("data-paused")).toBe("true");
    expect(list().children.length).toBe(1);

    toast.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }),
    );
    vi.advanceTimersByTime(200);
    expect(list().children.length).toBe(0);
  });

  // `duration` is read as each toast is taken on: a toast already shown keeps the
  // deadline it was given, and a change applies from the next toast.

  it("keeps a shown toast's deadline when duration changes to zero, and lets the next one stay", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const a = showArmed("A");
    vi.advanceTimersByTime(100);

    await declareDuration(0);
    vi.advanceTimersByTime(99);
    expect(dismissed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(dismissed).toEqual(["timeout A"]);
    expect(a.isConnected).toBe(false);

    const b = showArmed("B");
    vi.advanceTimersByTime(5_000);
    expect(b.isConnected).toBe(true);
    expect(b.hasAttribute("data-paused")).toBe(false);
  });

  it("neither stretches nor restarts a shown toast's deadline, and times the next one anew", async () => {
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    showArmed("A");
    vi.advanceTimersByTime(100);

    await declareDuration(500);
    vi.advanceTimersByTime(99);
    expect(dismissed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(dismissed).toEqual(["timeout A"]);

    showArmed("B");
    vi.advanceTimersByTime(499);
    expect(dismissed).toEqual(["timeout A"]);
    vi.advanceTimersByTime(1);
    expect(dismissed).toEqual(["timeout A", "timeout B"]);
  });

  it("keeps a held toast's banked time when duration changes", async () => {
    vi.useFakeTimers();
    triggerShow("Paused duration notification");
    const toast = item();
    controller().itemTargetConnected(toast);
    vi.advanceTimersByTime(50);
    toast.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: document.body }));

    await declareDuration(500);
    vi.advanceTimersByTime(1_000);
    expect(list().children.length).toBe(1);
    expect(toast.getAttribute("data-paused")).toBe("true");

    toast.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }),
    );
    vi.advanceTimersByTime(149);
    expect(list().children.length).toBe(1);
    vi.advanceTimersByTime(1);
    expect(list().children.length).toBe(0);
  });

  it("arms nothing and reports nothing from a duration change alone", async () => {
    await remount({ duration: 0, max: 0 });
    vi.useFakeTimers();
    const dismissed = recordDismissals();
    const shown: string[] = [];
    root().addEventListener("stimeo--toast:show", () => shown.push("show"));
    const toast = showArmed("Standing");

    await declareDuration(100);
    await settle();
    vi.advanceTimersByTime(1_000);
    expect(toast.isConnected).toBe(true);
    expect(toast.getAttribute("data-state")).not.toBe("leaving");
    expect(toast.hasAttribute("data-paused")).toBe(false);
    expect(dismissed).toEqual([]);
    expect(shown).toEqual(["show"]);
  });

  it("keeps a toast whose deadline lapsed while it is held, and dismisses it once released", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-20T00:00:00Z"));
    const dismissed: string[] = [];
    root().addEventListener("stimeo--toast:dismiss", (e) =>
      dismissed.push((e as CustomEvent).detail.reason),
    );
    triggerShow("Expired pause notification");
    const toast = item();
    controller().itemTargetConnected(toast);
    // The deadline passed while the timer sat queued (a throttled tab, a long task).
    vi.setSystemTime(new Date("2026-07-20T00:00:01Z"));

    toast.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: document.body }));

    // Holding is never what takes a toast away.
    expect(toast.getAttribute("data-paused")).toBe("true");
    vi.advanceTimersByTime(5000);
    expect(list().children.length).toBe(1);
    expect(dismissed).toEqual([]);

    toast.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }),
    );
    expect(toast.hasAttribute("data-paused")).toBe(false);
    vi.advanceTimersByTime(1);
    expect(list().children.length).toBe(0);
    expect(dismissed).toEqual(["timeout"]);
  });

  it("keeps focus inside a toast whose deadline lapsed before focus entered it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-20T00:00:00Z"));
    triggerShow("Expired pause notification");
    const toast = item();
    controller().itemTargetConnected(toast);
    const button = dismissButton(toast);
    if (!button) throw new Error("Dismiss button not found");

    // Real focus enters the lapsed-deadline window.
    // Removing the toast here would take the focused control with it.
    vi.setSystemTime(new Date("2026-07-20T00:00:01Z"));
    button.focus();
    button.dispatchEvent(
      new FocusEvent("focusin", { bubbles: true, relatedTarget: document.body }),
    );

    expect(document.activeElement).toBe(button);
    expect(list().children.length).toBe(1);
  });

  it("ignores non-Escape keys and prevents the delegated Escape action", () => {
    triggerShow("Keyboard notification");
    const toast = item();
    const enter = pressKey(toast, "Enter");
    expect(enter.defaultPrevented).toBe(false);
    expect(list().children.length).toBe(1);

    const escapeEvent = pressKey(toast, "Escape");
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(list().children.length).toBe(0);
  });

  it("keeps the toast when Escape cancels an IME composition", () => {
    triggerShow("Composing notification");
    const toast = item();
    // Widget-local half of the shared layered-Escape contract: a composing press
    // (e.g. in a text field inside the toast) steers the IME conversion,
    // never the toast.
    const composing = pressKey(toast, "Escape", { isComposing: true });
    expect(composing.defaultPrevented).toBe(false);
    expect(list().children.length).toBe(1);
  });

  it("consumes the repeats of a held Escape without dismissing the toast", () => {
    triggerShow("Held notification");
    const toast = item();
    expect(pressKey(toast, "Escape", { repeat: true }).defaultPrevented).toBe(true);
    expect(list().children.length).toBe(1);

    pressKey(toast, "Escape");
    expect(list().children.length).toBe(0);
  });

  it("dismisses immediately through the delegated button and reports user detail", () => {
    const listener = vi.fn();
    root().addEventListener("stimeo--toast:dismiss", listener);
    triggerShow("Manual notification");
    const toast = item();

    dismissButton(toast)?.click();

    expect(list().children.length).toBe(0);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0]?.[0]).toMatchObject({
      detail: { item: toast, reason: "user" },
    });
  });

  // `data-<identifier>-target` is a space-separated token list, so one element
  // declares the name beside other tokens or padded by whitespace. The element
  // the template carries and the toast a dismissal takes back both resolve from it.
  it.each([
    { label: "surrounding whitespace", attribute: " item " },
    { label: "a second token", attribute: "item toast-pinned" },
  ])("resolves an item target declared with $label", ({ attribute }) => {
    const templateItem = requireElement<HTMLTemplateElement>(
      "template[data-stimeo--toast-target='template']",
    ).content.querySelector<HTMLElement>("[data-stimeo--toast-target='item']");
    if (!templateItem) throw new Error("Template item not found");
    templateItem.setAttribute("data-stimeo--toast-target", attribute);

    triggerShow("Token list notification");

    expect(list().children.length).toBe(1);
    const toast = list().firstElementChild;
    if (!(toast instanceof HTMLElement)) throw new Error("Toast not appended");
    expect(message(toast)?.textContent).toBe("Token list notification");

    dismissButton(toast)?.click();

    expect(list().children.length).toBe(0);
  });

  it("keeps per-item pause, resume and dismiss actions on the item markup working", async () => {
    const template = requireElement<HTMLTemplateElement>(
      "#toast-root template[data-stimeo--toast-target='template']",
    );
    const templateItem = template.content.querySelector<HTMLElement>(
      "[data-stimeo--toast-target='item']",
    );
    const templateButton = template.content.querySelector<HTMLButtonElement>("button");
    templateItem?.setAttribute(
      "data-action",
      "mouseenter->stimeo--toast#pause mouseleave->stimeo--toast#resume",
    );
    templateButton?.removeAttribute("data-toast-dismiss");
    templateButton?.setAttribute("data-action", "click->stimeo--toast#dismiss");

    triggerShow("Per-item action notification");
    await tick();
    const toast = item();
    const itemButton = toast.querySelector<HTMLButtonElement>("button");
    toast.dispatchEvent(new MouseEvent("mouseenter"));
    expect(toast.getAttribute("data-paused")).toBe("true");

    itemButton?.click();
    expect(list().children.length).toBe(0);
  });

  it("rebinds delegated interaction when the list target is replaced", async () => {
    const replacement = document.createElement("ol");
    replacement.id = "toast-list";
    replacement.setAttribute("data-stimeo--toast-target", "list");
    list().replaceWith(replacement);
    await tick();

    triggerShow("Replacement list notification");
    dismissButton(item())?.click();

    expect(list().children.length).toBe(0);
  });

  it("delegates to a later list after a morph removes the only list", async () => {
    const arrival = list().cloneNode(false) as HTMLOListElement;
    const region = list().parentElement as HTMLElement;
    vi.useFakeTimers({ toFake: ["queueMicrotask"] });
    try {
      list().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
      list().remove();
      expect(() => vi.runAllTicks()).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
    await tick();
    region.prepend(arrival);
    await tick();

    triggerShow("Arrival list notification");
    dismissButton(item())?.click();

    expect(arrival.children.length).toBe(0);
  });

  it("takes on a toast that arrives after the only one left", () => {
    vi.useFakeTimers();
    const first = showArmed("First");
    dismissButtonOf(first).click();
    expect(list().children.length).toBe(0);
    const arrival = showArmed("Arrival");

    expect(arrival.dataset.state).toBe("entering");
    vi.advanceTimersByTime(200);
    expect(arrival.isConnected).toBe(false);
  });

  it("delegates interaction from a list that stays after an earlier one leaves", async () => {
    const original = list();
    const successor = original.cloneNode(false) as HTMLOListElement;
    original.after(successor);
    await tick();
    original.remove();
    await tick();

    expect(list()).toBe(successor);
    triggerShow("Successor list notification");
    dismissButton(item())?.click();

    expect(successor.children.length).toBe(0);
  });

  it("keeps delegating from the first list while a later one coexists", async () => {
    const original = list();
    const later = original.cloneNode(false) as HTMLOListElement;
    later.removeAttribute("id");
    original.after(later);
    await tick();

    triggerShow("First list notification");
    dismissButton(item())?.click();

    expect(original.children.length).toBe(0);
  });

  it("delegates interaction from an earlier list that stays after a later one leaves", async () => {
    const original = list();
    const later = original.cloneNode(false) as HTMLOListElement;
    later.removeAttribute("id");
    original.after(later);
    await tick();
    later.remove();
    await tick();

    expect(list()).toBe(original);
    triggerShow("Earlier list notification");
    dismissButton(item())?.click();

    expect(original.children.length).toBe(0);
  });

  it("attaches no delegation once it has disconnected", () => {
    const original = list();
    const later = original.cloneNode(false) as HTMLOListElement;
    later.removeAttribute("id");
    original.after(later);
    const instance = controller();
    instance.listTargetConnected();
    instance.disconnect();
    const attached = vi.spyOn(original, "addEventListener");
    later.remove();
    instance.listTargetDisconnected(later);

    expect(attached).not.toHaveBeenCalled();
  });

  describe("the toasts a list that stays already holds", () => {
    /** Server-rendered toasts with the given wordings, as a list's inner markup. */
    const serverToasts = (...names: string[]): string =>
      names
        .map(
          (name) => `<li data-stimeo--toast-target="item" tabindex="0">
            <span role="status" data-toast-slot="message">${name}</span>
            <button type="button" data-toast-dismiss>Dismiss</button></li>`,
        )
        .join("");

    /**
     * Inserts a list holding server-rendered toasts after the current one and makes the
     * target callbacks Stimulus makes for them directly, so the test stays synchronous.
     */
    const insertSuccessor = (...names: string[]): [HTMLOListElement, HTMLOListElement] => {
      const original = list();
      const successor = original.cloneNode(false) as HTMLOListElement;
      successor.removeAttribute("id");
      successor.innerHTML = serverToasts(...names);
      original.after(successor);
      controller().listTargetConnected();
      for (const toast of Array.from(successor.children)) {
        controller().itemTargetConnected(toast as HTMLElement);
      }
      return [original, successor];
    };
    const toastsOf = (holder: HTMLElement) => Array.from(holder.children) as HTMLElement[];

    it("are taken in with a phase and a timer once the earlier list leaves", () => {
      vi.useFakeTimers();
      const dismissed = recordDismissals();
      const [original, successor] = insertSuccessor("Server");
      const [toast] = toastsOf(successor);
      expect(toast?.hasAttribute("data-state")).toBe(false);
      original.remove();
      controller().listTargetDisconnected(original);

      expect(toast?.dataset.state).toBe("entering");
      vi.advanceTimersByTime(200);
      expect(toast?.isConnected).toBe(false);
      expect(dismissed).toEqual(["timeout Server"]);
    });

    it("count against the limit once taken in", () => {
      vi.useFakeTimers();
      const dismissed = recordDismissals();
      const [original, successor] = insertSuccessor("First", "Second");
      original.remove();
      controller().listTargetDisconnected(original);
      controller().show(new CustomEvent("show", { detail: { message: "Third" } }));
      const third = successor.lastElementChild as HTMLElement;
      controller().itemTargetConnected(third);

      expect(dismissed).toEqual(["limit First"]);
    });

    it("are taken in silently, with nothing evicted over the limit", () => {
      vi.useFakeTimers();
      const dismissed = recordDismissals();
      const [original, successor] = insertSuccessor("First", "Second", "Third");
      original.remove();
      controller().listTargetDisconnected(original);

      expect(dismissed).toEqual([]);
      expect(toastsOf(successor).map((toast) => toast.dataset.state)).toEqual([
        "entering",
        "entering",
        "entering",
      ]);
    });

    it("are left alone once the controller has disconnected", () => {
      vi.useFakeTimers();
      const [original, successor] = insertSuccessor("Server");
      const instance = controller();
      instance.disconnect();
      original.remove();
      instance.listTargetDisconnected(original);

      expect(toastsOf(successor)[0]?.hasAttribute("data-state")).toBe(false);
    });

    it("tolerates the removal of the only list", () => {
      const only = list();
      only.remove();

      expect(() => controller().listTargetDisconnected(only)).not.toThrow();
    });

    it("meet the limit as they arrive when the list is replaced in one task", async () => {
      const dismissed = recordDismissals();
      const replacement = list().cloneNode(false) as HTMLOListElement;
      replacement.innerHTML = serverToasts("First", "Second", "Third", "Fourth");
      list().replaceWith(replacement);
      await tick();

      expect(dismissed).toEqual(["limit First", "limit Second"]);
      expect(shownNames()).toEqual(["Third", "Fourth"]);
    });
  });

  it("ignores direct item actions when the required list target is missing", async () => {
    triggerShow("Missing list notification");
    const toast = item();
    list().remove();
    await tick();

    expect(() => controller().dismiss({ currentTarget: toast } as unknown as Event)).not.toThrow();
    expect(() =>
      controller().onKeydown({
        key: "Escape",
        currentTarget: toast,
        preventDefault: vi.fn(),
      } as unknown as KeyboardEvent),
    ).not.toThrow();
  });

  it("finalizes one dismissal when a leaving item is dismissed repeatedly", () => {
    vi.useFakeTimers();
    const listener = vi.fn();
    root().addEventListener("stimeo--toast:dismiss", listener);
    triggerShow("Single finalize notification");
    const toast = item();
    toast.style.transitionDuration = "100ms";

    dismissButton(toast)?.click();
    dismissButton(toast)?.click();
    controller().enforceMaxLimit();
    expect(toast.dataset.state).toBe("leaving");
    vi.advanceTimersByTime(100);

    expect(list().children.length).toBe(0);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("waits for the longest transition property including its delay before finalizing", () => {
    vi.useFakeTimers();
    const listener = vi.fn();
    root().addEventListener("stimeo--toast:dismiss", listener);
    triggerShow("Longest transition notification");
    const toast = item();
    // The leave animation spans two properties; the longer one also carries a
    // delay, so removal must wait 100 + 60 = 160ms — not the first value (50ms).
    // Stubbed (not inline styles) so emulator normalization of computed
    // multi-value transition lists cannot skew the parsed timings.
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      transitionProperty: "opacity, transform",
      transitionDuration: "50ms, 100ms",
      transitionDelay: "0ms, 60ms",
    } as CSSStyleDeclaration);

    dismissButton(toast)?.click();
    expect(toast.dataset.state).toBe("leaving");
    vi.advanceTimersByTime(159);
    expect(list().children.length).toBe(1);
    expect(listener).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(list().children.length).toBe(0);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("has no machine-detectable a11y violations with a live toast present", async () => {
    disableAutoDismiss();
    triggerShow("Saved successfully");

    await expectNoA11yViolations(root());
  });

  it("announces listitem, status message, and dismiss button in order", async () => {
    disableAutoDismiss();
    triggerShow("File saved");
    await vi.waitFor(() =>
      expect(message(item())?.querySelector("[aria-hidden='true']")).toBeNull(),
    );

    const phrases = await captureSpeech({ container: list(), steps: 7 });
    expect(phrases).toEqual([
      "list",
      "listitem, level 1, position 1, set size 1",
      "status",
      "File saved",
      "end of status",
      "button, Dismiss",
      "end of listitem, level 1, position 1, set size 1",
      "end of list",
    ]);
  });

  it("removes delegated listeners on disconnect", () => {
    triggerShow("Disconnected interaction");
    const toast = item();
    const button = dismissButton(toast);
    turnOff();

    button?.click();
    pressKey(toast, "Escape");

    expect(list().children.length).toBe(1);
  });

  it.each([false, true])(
    "releases and rearms delegation after repeated disconnects with replacement=%s",
    (replace) => {
      vi.useFakeTimers();
      disableAutoDismiss();
      const instance = controller();
      const previous = list();
      const region = previous.parentElement;
      if (!region) throw new Error("Toast region not found");
      const delegated = ["click", "focusin", "focusout", "keydown", "mouseover", "mouseout"];
      instance.disconnect();
      const ledger = recordListeners();
      const dismissed = recordDismissals();
      try {
        instance.connect();
        const retained = showArmed("Retained");
        expect(ledger.live(previous).map(({ type }) => type)).toEqual(delegated);

        instance.disconnect();
        instance.disconnect();
        dismissButtonOf(retained).click();
        expect(ledger.live(previous)).toEqual([]);
        expect(retained.isConnected).toBe(true);
        expect(dismissed).toEqual([]);

        let current = previous;
        if (replace) {
          previous.remove();
          instance.listTargetDisconnected(previous);
          instance.connect();
          instance.disconnect();
          instance.disconnect();
          current = previous.cloneNode(false) as HTMLOListElement;
          region.append(current);
          instance.listTargetConnected();
        } else {
          instance.itemTargetConnected(retained);
        }
        instance.connect();
        instance.connect();
        expect(ledger.live(current).map(({ type }) => type)).toEqual(delegated);
        if (replace) {
          expect(ledger.live(previous)).toEqual([]);
          dismissButtonOf(retained).click();
          expect(retained.parentElement).toBe(previous);
          expect(dismissed).toEqual([]);
        }

        const active = replace ? showArmed("Replacement") : retained;
        dismissButtonOf(active).click();
        expect(active.isConnected).toBe(false);
        expect(dismissed).toEqual([`user ${replace ? "Replacement" : "Retained"}`]);
        instance.disconnect();
        expect(ledger.live(current)).toEqual([]);
      } finally {
        ledger.restore();
      }
    },
  );

  it("clears auto-dismiss and pending animation callbacks on disconnect", () => {
    vi.useFakeTimers();
    const listener = vi.fn();
    root().addEventListener("stimeo--toast:dismiss", listener);
    triggerShow("Async teardown notification");
    const toast = item();
    controller().itemTargetConnected(toast);
    expect(toast.dataset.state).toBe("entering");

    turnOff();
    vi.advanceTimersByTime(1_000);

    expect(list().children.length).toBe(1);
    expect(toast.dataset.state).toBe("entering");
    expect(listener).not.toHaveBeenCalled();
  });

  it("drops the entering frame of a toast dismissed before it runs, and cancels it once", () => {
    vi.useFakeTimers();
    const frames = stubFrames();
    const toast = showArmed("Early dismissal");
    toast.style.transitionProperty = "opacity";
    toast.style.transitionDuration = "100ms";

    dismissButtonOf(toast).click();
    expect(frames.pending()).toBe(0);

    vi.advanceTimersByTime(100);
    expect(toast.isConnected).toBe(false);
    controller().itemTargetDisconnected(toast);
    turnOff();
    expect(frames.stale()).toEqual([]);
  });

  it("forgets an entering frame once it has run, so dismissing the toast cancels none", () => {
    vi.useFakeTimers();
    const frames = stubFrames();
    const toast = showArmed("Settled");
    frames.paint();
    expect(toast.dataset.state).toBe("visible");

    dismissButtonOf(toast).click();

    expect(toast.isConnected).toBe(false);
    expect(frames.stale()).toEqual([]);
  });

  it("forgets the frames a disconnect cancelled, so the next connection cancels none of them again", () => {
    vi.useFakeTimers();
    const frames = stubFrames();
    const toast = showArmed("Interrupted");

    turnOff();
    expect(frames.pending()).toBe(0);
    // Stimulus reports the toasts the list holds ahead of `connect()`.
    controller().itemTargetConnected(toast);
    controller().connect();
    turnOff();

    expect(frames.stale()).toEqual([]);
  });

  it("forgets the frames a disconnect cancelled for a toast that left while disconnected", () => {
    vi.useFakeTimers();
    const frames = stubFrames();
    const toast = showArmed("Interrupted");

    turnOff();
    toast.remove();
    controller().connect();
    turnOff();

    expect(frames.stale()).toEqual([]);
  });

  it("moves delegation off the previous list when a replacement list connects before it leaves", () => {
    const previous = list();
    const delegated = ["click", "focusin", "focusout", "keydown", "mouseover", "mouseout"];
    turnOff();
    const ledger = recordListeners();
    try {
      controller().connect();
      expect(ledger.live(previous).map(({ type }) => type)).toEqual(delegated);
      const replacement = document.createElement("ol");
      replacement.setAttribute("data-stimeo--toast-target", "list");
      previous.before(replacement);

      controller().listTargetConnected();

      expect(ledger.live(previous)).toEqual([]);
      expect(ledger.live(replacement).map(({ type }) => type)).toEqual(delegated);
    } finally {
      ledger.restore();
    }
  });

  it("removes a leaving toast as it disconnects and leaves its removal timer nothing to do", () => {
    vi.useFakeTimers();
    const listener = vi.fn();
    root().addEventListener("stimeo--toast:dismiss", listener);
    triggerShow("Finalize teardown notification");
    const toast = item();
    toast.style.transitionDuration = "100ms";
    dismissButton(toast)?.click();
    expect(toast.dataset.state).toBe("leaving");

    turnOff();
    expect(list().children.length).toBe(0);
    list().append(toast);
    vi.advanceTimersByTime(100);

    expect(list().children.length).toBe(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps multiple controller instances independent", async () => {
    document.body.insertAdjacentHTML("beforeend", markup({ suffix: "-second" }));
    await tick();

    triggerShow("First instance");
    triggerShow("Second instance", "alert", "-second");
    dismissButton(item())?.click();

    expect(list().children.length).toBe(0);
    expect(list("-second").children.length).toBe(1);
    expect(message(item("-second"))?.textContent).toBe("Second instance");
  });

  it.each(["entering", "visible", "leaving"] as const)(
    "repairs retained %s output without resetting its phase or deadline",
    async (phase) => {
      await remount({ duration: 1000, max: 0 });
      vi.useFakeTimers();
      let frame: FrameRequestCallback | undefined;
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        frame = callback;
        return 1;
      });
      const toast = showArmed("Phase");
      expect(toast.dataset.state).toBe("entering");
      if (phase !== "entering") frame?.(0);
      if (phase === "leaving") {
        toast.style.transitionProperty = "opacity";
        toast.style.transitionDuration = "1s";
        dismissButton(toast)?.click();
      }
      expect(toast.dataset.state).toBe(phase);
      await vi.advanceTimersByTimeAsync(400);
      const dispatch = vi.spyOn(controller(), "dispatch");
      for (const origin of [root(), toast]) {
        toast.removeAttribute("data-state");
        origin.dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
        await settle();
        expect(toast.dataset.state).toBe(phase);
        expect(dispatch).not.toHaveBeenCalled();
      }
      if (phase === "entering") {
        frame?.(400);
        expect(toast.dataset.state).toBe("visible");
      }
      if (phase === "leaving") dismissButton(toast)?.click();
      await vi.advanceTimersByTimeAsync(599);
      expect(toast.isConnected).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(toast.isConnected).toBe(false);
      expect(dispatch).toHaveBeenCalledExactlyOnceWith("dismiss", {
        detail: { item: toast, reason: phase === "leaving" ? "user" : "timeout" },
      });
    },
  );

  describe("a morph takes the state of a leaving toast, and the repair has not run", () => {
    let dismissals: { item: HTMLElement; reason: string }[];

    beforeEach(async () => {
      await remount({ duration: 0, max: 1 });
      vi.useFakeTimers();
      dismissals = [];
      root().addEventListener("stimeo--toast:dismiss", (event) => {
        dismissals.push((event as CustomEvent<(typeof dismissals)[number]>).detail);
      });
    });

    it.each([
      ["dismiss(item)", (toast: HTMLElement) => controller().dismiss(toast)],
      ["its close button", (toast: HTMLElement) => dismissButton(toast)?.click()],
      ["Escape inside it", (toast: HTMLElement) => pressKey(dismissButtonOf(toast), "Escape")],
      ["another toast over the limit", () => triggerShow("Next")],
    ])("leaves when it was going to, once, whatever asks: %s", async (_, ask) => {
      const toast = showArmed("Going");
      toast.style.transitionDuration = "1s";
      controller().dismiss(toast);
      await vi.advanceTimersByTimeAsync(600);

      toast.removeAttribute("data-state");
      toast.removeAttribute("inert");
      ask(toast);
      await vi.advanceTimersByTimeAsync(399);
      expect(toast.isConnected).toBe(true);
      expect(dismissals).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(toast.isConnected).toBe(false);
      expect(dismissals).toEqual([{ item: toast, reason: "api" }]);
    });

    it("keeps an item the page marked leaving out of a dismissal", async () => {
      const toast = showArmed("Marked");
      toast.dataset.state = "leaving";
      root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
      await settle();

      toast.removeAttribute("data-state");
      controller().dismiss(toast);
      expect(toast.isConnected).toBe(true);
      expect(dismissals).toEqual([]);
    });
  });

  it.each(["its dismissal", "a reconnect that cut its exit short"])(
    "takes on anew a toast the page puts back as %s is reported",
    async (cause) => {
      await remount({ duration: 1000, max: 0 });
      vi.useFakeTimers();
      const toast = showArmed("Back");
      const reasons: string[] = [];
      root().addEventListener("stimeo--toast:dismiss", (event) => {
        reasons.push((event as CustomEvent<{ reason: string }>).detail.reason);
        if (reasons.length > 1) return;
        toast.removeAttribute("data-state");
        list().append(toast);
      });
      if (cause === "its dismissal") controller().dismiss(toast);
      else {
        toast.style.transitionDuration = "1s";
        controller().dismiss(toast);
        toast.style.transitionDuration = "";
        const [host, parent] = [root(), root().parentElement as HTMLElement];
        host.remove();
        await settle();
        parent.append(host);
      }
      await settle();

      expect(reasons).toEqual(["api"]);
      expect(toast.dataset.state).toBe("entering");
      await vi.advanceTimersByTimeAsync(999);
      expect(toast.isConnected).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(reasons).toEqual(["api", "timeout"]);
    },
  );

  it("takes on anew a leaving toast that comes back after it left the list", async () => {
    await remount({ duration: 1000, max: 0 });
    vi.useFakeTimers();
    const toast = showArmed("Away and back");
    const reasons: string[] = [];
    root().addEventListener("stimeo--toast:dismiss", (event) => {
      reasons.push((event as CustomEvent<{ reason: string }>).detail.reason);
    });
    toast.style.transitionDuration = "1s";
    controller().dismiss(toast);
    toast.style.transitionDuration = "";
    await settle();
    // The repair finds it outside the list before Stimulus reports that it left.
    root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
    root().append(toast);
    await settle();
    expect(toast.hasAttribute("inert")).toBe(false);

    toast.removeAttribute("data-state");
    list().append(toast);
    await settle();
    expect(toast.dataset.state).toBe("entering");
    await vi.advanceTimersByTimeAsync(1000);
    expect(toast.isConnected).toBe(false);
    expect(reasons).toEqual(["timeout"]);
  });

  it("does not overwrite an authored leaving phase during morph repair", async () => {
    await remount({ duration: 0, max: 0 });
    vi.useFakeTimers();
    const toast = showArmed("Authored departure");
    toast.dataset.state = "leaving";
    root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
    await settle();
    expect(toast.dataset.state).toBe("leaving");
    toast.removeAttribute("data-state");
    root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
    await settle();
    expect(toast.dataset.state).toBe("leaving");
    await vi.advanceTimersByTimeAsync(30);
    expect(toast.dataset.state).toBe("leaving");
    expect(toast.isConnected).toBe(true);
  });
  it("takes a stale pause hook back after the final hold was released", async () => {
    await remount({ duration: 1000, max: 0 });
    vi.useFakeTimers();
    const toast = showArmed("Pause hook");
    toast.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(toast.dataset.paused).toBe("true");
    toast.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    await settle();
    expect(toast.hasAttribute("data-paused")).toBe(false);
    toast.setAttribute("data-paused", "true");
    const dispatch = vi.spyOn(controller(), "dispatch");
    root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
    await settle();
    expect(toast.hasAttribute("data-paused")).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("repairs the current list without reclaiming a transferred item's phase", async () => {
    disconnectAndStopApplication(application);
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    document.body.innerHTML = `<div id="toast-root" data-controller="stimeo--toast" data-stimeo--toast-duration-value="0" data-stimeo--toast-max-value="0"><ol id="toast-list" data-stimeo--toast-target="list"><li id="transferred" data-stimeo--toast-target="item">Transferred</li><li id="owned" data-stimeo--toast-target="item">Owned</li></ol><aside id="outside"></aside></div>`;
    application = Application.start();
    application.register("stimeo--toast", ToastController);
    await vi.advanceTimersByTimeAsync(0);
    const transferred = requireElement<HTMLElement>("#transferred");
    const owned = requireElement<HTMLElement>("#owned");
    expect(transferred.dataset.state).toBe("entering");
    expect(owned.dataset.state).toBe("entering");
    root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
    requireElement("#outside").append(transferred);
    transferred.dataset.state = "consumer";
    owned.removeAttribute("data-state");
    await Promise.resolve();
    expect(transferred.dataset.state).toBe("consumer");
    expect(owned.dataset.state).toBe("entering");
  });

  /**
   * A toast between its dismissal and its removal is on screen as presentation only, whatever
   * started the exit and however many leave at once.
   */
  describe("a toast on its way out", () => {
    /** Shows a toast whose exit lasts `ms`. */
    const showLasting = (text: string, ms = 100): HTMLElement => {
      const toast = showArmed(text);
      toast.style.transitionProperty = "opacity";
      toast.style.transitionDuration = `${ms}ms`;
      return toast;
    };
    const inertNames = () =>
      Array.from(list().children)
        .filter((toast) => toast.hasAttribute("inert"))
        .map((toast) => message(toast as HTMLElement)?.textContent);

    beforeEach(async () => {
      await remount({ duration: 0, max: 0 });
      vi.useFakeTimers();
    });

    it("is inert until it is removed, each on its own", async () => {
      const first = showLasting("First", 100);
      const second = showLasting("Second", 200);
      showLasting("Third");
      await vi.advanceTimersByTimeAsync(150);
      expect(inertNames()).toEqual([]);
      const reported: boolean[] = [];
      root().addEventListener("stimeo--toast:dismiss", (event) =>
        reported.push(
          (event as CustomEvent<{ item: HTMLElement }>).detail.item.hasAttribute("inert"),
        ),
      );

      controller().dismiss(first);
      controller().dismiss(second);

      expect(inertNames()).toEqual(["First", "Second"]);
      expect(isLeaving(dismissButtonOf(first))).toBe(true);
      expect(isLeaving(dismissButtonOf(second))).toBe(true);

      vi.advanceTimersByTime(100);

      expect(shownNames()).toEqual(["Second", "Third"]);
      expect(inertNames()).toEqual(["Second"]);
      expect(isLeaving(dismissButtonOf(first))).toBe(false);

      vi.advanceTimersByTime(100);

      expect(shownNames()).toEqual(["Third"]);
      expect(inertNames()).toEqual([]);
      expect(reported).toEqual([false, false]);
    });

    it.each<[string, number, () => unknown]>([
      ["its transition has run", 100, () => vi.advanceTimersByTime(100)],
      ["it has none to run", 0, () => {}],
      ["the controller is turned off", 100, () => turnOff()],
    ])("gives the inert back only once it is off the page: %s", async (_, ms, end) => {
      const toast = showLasting("Saved", ms);
      await settle();
      const returned = recordInertReturns(toast);

      controller().dismiss(toast);
      end();

      expect(toast.isConnected).toBe(false);
      expect(returned).toEqual([false]);
    });

    it("moves focus out while it is still live, then turns inert", () => {
      const toast = showLasting("Saved");
      const previous = requireElement<HTMLButtonElement>("#show-trigger");
      const seen: string[] = [];
      previous.addEventListener("focus", () =>
        seen.push(`${toast.dataset.state} / ${toast.hasAttribute("inert")}`),
      );
      dismissButtonOf(toast).focus();

      dismissButtonOf(toast).click();

      expect(seen).toEqual(["entering / false"]);
      expect(document.activeElement).toBe(previous);
      expect(toast.getAttribute("inert")).toBe("");
    });

    it.each(["timeout", "limit"] as const)(
      "moves focus nothing holds the toast for out of one that leaves by %s",
      async (reason) => {
        if (reason === "timeout") controller().durationValue = 200;
        const toast = showLasting("Saved");
        const log = recordDismissals();
        dismissButtonOf(toast).focus();
        // The page reports the focus as gone while it is still inside, so no hold keeps it.
        focusOut(dismissButtonOf(toast), document.body);
        await settle();
        if (reason === "timeout") {
          await vi.advanceTimersByTimeAsync(200);
        } else {
          showLasting("Newer");
          controller().maxValue = 1;
          controller().enforceMaxLimit();
        }

        expect(toast.dataset.state).toBe("leaving");
        expect(toast.hasAttribute("inert")).toBe(true);
        expect(toast.contains(document.activeElement)).toBe(false);
        await vi.advanceTimersByTimeAsync(100);
        expect(log).toEqual([`${reason} Saved`]);
      },
    );

    it("runs one exit when the focus it moves out dismisses it as well", () => {
      const toast = showLasting("Saved");
      const log = recordDismissals();
      requireElement("#show-trigger").addEventListener("focus", () =>
        controller().dismiss(dismissButtonOf(toast)),
      );
      dismissButtonOf(toast).focus();

      dismissButtonOf(toast).click();
      expect(toast.hasAttribute("inert")).toBe(true);
      vi.advanceTimersByTime(500);

      // The dismissal nested in the focus move is the one that ran.
      expect(log).toEqual(["api Saved"]);
    });

    it("stays inert through a morph that renders the list again", async () => {
      const toast = showLasting("Saved");
      controller().dismiss(toast);
      morphAttributes(toast, {
        "data-stimeo--toast-target": "item",
        style: "transition-property: opacity; transition-duration: 100ms",
      });
      // The control: the morph took the inert off.
      expect(toast.hasAttribute("inert")).toBe(false);

      await settle();

      expect(toast.getAttribute("inert")).toBe("");
      expect(toast.dataset.state).toBe("leaving");
      await vi.advanceTimersByTimeAsync(100);
      expect(toast.isConnected).toBe(false);
      expect(toast.hasAttribute("inert")).toBe(false);
    });

    it("gives the inert back to an item the page takes over mid-exit", async () => {
      const toast = showLasting("Saved");
      const log = recordDismissals();
      await settle();
      controller().dismiss(toast);
      expect(toast.hasAttribute("inert")).toBe(true);

      document.body.append(toast);
      await settle();

      expect(toast.hasAttribute("inert")).toBe(false);
      expect(isLeaving(toast)).toBe(false);
      await vi.advanceTimersByTimeAsync(100);
      expect(toast.isConnected).toBe(true);

      // The exit ended with the item's stay on the list, so no later connection reports it.
      turnOff();
      controller().connect();
      expect(log).toEqual([]);
      expect(toast.isConnected).toBe(true);
    });

    it("goes at once when the controller disconnects, and is reported on the next connection", () => {
      const toast = showLasting("Saved");
      const other = showLasting("Other");
      const log = recordDismissals();
      dismissButtonOf(toast).click();

      turnOff();

      expect(toast.isConnected).toBe(false);
      expect(toast.hasAttribute("inert")).toBe(false);
      expect(isLeaving(toast)).toBe(false);
      expect(other.isConnected).toBe(true);
      expect(log).toEqual([]);

      controller().connect();
      expect(log).toEqual(["user Saved"]);
      vi.advanceTimersByTime(100);
      turnOff();
      controller().connect();
      expect(log).toEqual(["user Saved"]);
      expect(other.isConnected).toBe(true);
    });

    it("goes with the identifier, so the page keeps no toast nothing can dismiss", async () => {
      const toast = showLasting("Saved");
      const other = showLasting("Other");
      await settle();
      controller().dismiss(toast);

      root().removeAttribute("data-controller");
      await settle();

      expect(toast.isConnected).toBe(false);
      expect(other.isConnected).toBe(true);
    });

    it("lets a listener of an exit reported on reconnect dismiss another toast as usual", () => {
      const toast = showLasting("Saved");
      const other = showLasting("Other");
      const log = recordDismissals();
      dismissButtonOf(toast).click();
      turnOff();
      root().addEventListener("stimeo--toast:dismiss", () => controller().dismiss(other), {
        once: true,
      });

      controller().connect();

      expect(log).toEqual(["user Saved"]);
      expect(other.dataset.state).toBe("leaving");
      expect(other.hasAttribute("inert")).toBe(true);
      vi.advanceTimersByTime(100);
      expect(log).toEqual(["user Saved", "api Other"]);
    });

    it("reports each exit once when a listener reconnects the controller in between", () => {
      const toasts = [showLasting("First"), showLasting("Second")];
      const log = recordDismissals();
      for (const toast of toasts) dismissButtonOf(toast).click();
      turnOff();
      const reconnect = () => {
        turnOff();
        controller().connect();
      };
      root().addEventListener("stimeo--toast:dismiss", reconnect, { once: true });

      controller().connect();

      expect(log).toEqual(["user First", "user Second"]);
    });

    it("hands the focus inside it to the toast that stays, and from there past both", () => {
      const toast = showLasting("Saved");
      const other = showLasting("Other");
      dismissButtonOf(toast).focus();

      dismissButtonOf(toast).click();
      expect(other.contains(document.activeElement)).toBe(true);

      controller().dismiss(other);
      expect(list().contains(document.activeElement)).toBe(false);
    });

    it("goes on leaving when it moves within the list", async () => {
      const toast = showLasting("Saved");
      showLasting("Other");
      const log = recordDismissals();
      await settle();
      controller().dismiss(toast);

      list().append(toast);
      await settle();

      expect(toast.hasAttribute("inert")).toBe(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(shownNames()).toEqual(["Other"]);
      expect(log).toEqual(["api Saved"]);
    });

    it("leaves an item the page took off the list in the turn of the disconnection alone", () => {
      const toast = showLasting("Saved");
      const log = recordDismissals();
      dismissButtonOf(toast).click();
      root().append(toast);

      turnOff();

      expect(toast.isConnected).toBe(true);
      expect(toast.hasAttribute("inert")).toBe(false);
      controller().connect();
      expect(toast.isConnected).toBe(true);
      expect(log).toEqual([]);
    });

    it("drops a toast a restored page was copied with mid-exit, silently, and keeps the rest", async () => {
      vi.useRealTimers();
      const toast = showLasting("Leaving", 1000);
      showLasting("Kept");
      const authored = document.createElement("li");
      authored.setAttribute("data-stimeo--toast-target", "item");
      authored.dataset.state = "leaving";
      authored.id = "authored";
      list().append(authored);
      dismissButtonOf(toast).click();
      expect(toast.hasAttribute("inert")).toBe(true);
      const reported = vi.fn();
      document.addEventListener("stimeo--toast:dismiss", reported);

      try {
        application = await restoreFromCache(application, (restored) =>
          restored.register("stimeo--toast", ToastController),
        );
      } finally {
        document.removeEventListener("stimeo--toast:dismiss", reported);
      }

      expect(list().children).toHaveLength(2);
      expect(message(list().children[0] as HTMLElement)?.textContent).toBe("Kept");
      expect(list().children[1]?.id).toBe("authored");
      expect(inertNames()).toEqual([]);
      expect(reported).not.toHaveBeenCalled();
    });

    it("writes no inert on an item the page marked leaving itself", async () => {
      const toast = showLasting("Saved");
      toast.dataset.state = "leaving";
      root().dispatchEvent(new Event("turbo:morph-element", { bubbles: true }));
      await settle();

      expect(toast.hasAttribute("inert")).toBe(false);
    });
  });

  describe("element action source", () => {
    it("leaves Escape on an out-of-list item while dismissing an owned positive control", () => {
      disableAutoDismiss();
      const owned = showArmed("Owned");
      const foreign = owned.cloneNode(true) as HTMLElement;
      root().append(foreign);
      foreign.addEventListener("probe", (event) => controller().onKeydown(event as KeyboardEvent));
      const ignored = new KeyboardEvent("probe", { key: "Escape", cancelable: true });
      foreign.dispatchEvent(ignored);
      expect(ignored.defaultPrevented).toBe(false);
      expect(foreign.isConnected).toBe(true);
      const accepted = pressKey(owned, "Escape");
      expect(accepted.defaultPrevented).toBe(true);
      expect(owned.isConnected).toBe(false);
    });

    it("dismisses a descendant as api beside a working DOM action", () => {
      disableAutoDismiss();
      const seen: string[] = [];
      root().addEventListener("stimeo--toast:dismiss", (event) =>
        seen.push((event as CustomEvent).detail.reason),
      );
      const dom = showArmed("DOM");
      dismissButton(dom)?.click();
      expect(seen).toEqual(["user"]);
      const api = showArmed("API");
      const descendant = dismissButton(api);
      if (!descendant) throw new Error("Missing dismiss control");
      controller().dismiss(descendant);
      expect(seen).toEqual(["user", "api"]);
      expect(api.isConnected).toBe(false);
    });

    it("pauses and resumes an owned descendant while preserving the focus hold", () => {
      const toast = showArmed("Hold");
      const child = dismissButton(toast);
      if (!child) throw new Error("Missing dismiss control");
      controller().pause(child);
      expect(toast.getAttribute("data-paused")).toBe("true");
      child.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      controller().resume(child);
      expect(toast.getAttribute("data-paused")).toBe("true");
      child.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      expect(toast.hasAttribute("data-paused")).toBe(false);
    });

    it("rejects a foreign item and a nested instance item", async () => {
      disableAutoDismiss();
      const foreign = document.createElement("li");
      foreign.setAttribute("data-stimeo--toast-target", "item");
      document.body.append(foreign);
      controller().dismiss(foreign);
      controller().pause(foreign);
      controller().resume(foreign);
      expect(foreign.isConnected).toBe(true);
      const nested = document.createElement("div");
      nested.innerHTML = markup({ suffix: "-nested", duration: 0 });
      nested
        .querySelector("ol")
        ?.insertAdjacentHTML(
          "beforeend",
          '<li data-stimeo--toast-target="item" id="nested-api-toast">Nested</li>',
        );
      list().append(nested);
      await tick();
      const nestedItem = requireElement<HTMLElement>("#nested-api-toast");
      controller().dismiss(nestedItem);
      expect(nestedItem.isConnected).toBe(true);
    });
  });

  it("does not claim an outer item through a nested controller's unmarked descendant", async () => {
    disableAutoDismiss();
    const outer = showArmed("Outer");
    const nested = document.createElement("div");
    nested.innerHTML = markup({ suffix: "-unmarked", duration: 0 });
    outer.append(nested);
    const child = document.createElement("button");
    child.textContent = "Nested control";
    nested.querySelector("ol")?.append(child);
    await tick();
    child.addEventListener("click", (event) => controller().dismiss(event));
    child.click();
    controller().dismiss(child);
    controller().pause(child);
    controller().resume(child);
    expect(outer.isConnected).toBe(true);
    expect(outer.hasAttribute("data-paused")).toBe(false);
  });
});
