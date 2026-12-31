import { Application } from "@hotwired/stimulus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditableController } from "../src/controllers/editable_controller";
import { expectNoA11yViolations } from "./helpers/a11y";
import { keyEvent, press as pressKey } from "./helpers/keyboard";
import { recordListeners } from "./helpers/listeners";
import { captureSpeech } from "./helpers/speech";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { withoutAttribute } from "./helpers/target_gap";
import { tick } from "./helpers/timing";

/*
 * Behavioral tests for `EditableController`: the display ⇄ edit toggle —
 * entering edit mode (focus + select), `Enter` save / `Escape` cancel, blur
 * behavior under `submitOnBlur`, the `change`/`cancel` events, and `F2`.
 */

const markup = (submitOnBlur = true) => `
  <div data-controller="stimeo--editable"
       data-stimeo--editable-submit-on-blur-value="${submitOnBlur}">
    <button type="button" aria-label="Edit title"
            data-stimeo--editable-target="display"
            data-action="click->stimeo--editable#edit
                         keydown->stimeo--editable#onDisplayKeydown">Original</button>
    <input type="text" aria-label="Title" hidden
           data-stimeo--editable-target="input"
           data-action="keydown->stimeo--editable#onKeydown" />
  </div>`;

describe("EditableController", () => {
  let application: Application;

  const mount = async (submitOnBlur = true) => {
    document.body.innerHTML = markup(submitOnBlur);
    application = Application.start();
    application.register("stimeo--editable", EditableController);
    await tick();
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  const root = () =>
    document.querySelector<HTMLElement>("[data-controller='stimeo--editable']") as HTMLElement;
  const display = () =>
    document.querySelector<HTMLElement>("[data-stimeo--editable-target='display']") as HTMLElement;
  const input = () =>
    document.querySelector<HTMLInputElement>(
      "[data-stimeo--editable-target='input']",
    ) as HTMLInputElement;
  const key = (el: HTMLElement, init: KeyboardEventInit) =>
    !pressKey(el, init.key ?? "", { bubbles: true, ...init }).defaultPrevented;

  it("starts in display mode with the input hidden", async () => {
    await mount();
    expect(root().dataset.mode).toBe("display");
    expect(display().hidden).toBe(false);
    expect(input().hidden).toBe(true);
  });

  it("enters edit mode on click, focusing and selecting the input", async () => {
    await mount();
    display().click();
    expect(root().dataset.mode).toBe("editing");
    expect(display().hidden).toBe(true);
    expect(input().hidden).toBe(false);
    expect(input().value).toBe("Original");
    expect(document.activeElement).toBe(input());
  });

  it("keeps editing when hiding the display reports its own departure", async () => {
    // When a click focuses the display first, hiding it to enter edit mode
    // reports a focusout with nowhere to go. Reading that as "the user left"
    // would commit and close the editor the moment it opened.
    await mount();
    display().focus();
    display().click();
    display().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));

    expect(root().dataset.mode).toBe("editing");
    expect(input().hidden).toBe(false);
  });

  it("enters edit mode on F2 from the display element", async () => {
    await mount();
    key(display(), { key: "F2" });
    expect(root().dataset.mode).toBe("editing");
  });

  it("yields a display F2 already consumed by another handler", async () => {
    await mount();
    root().addEventListener("keydown", (event) => event.preventDefault(), { capture: true });

    const event = pressKey(display(), "F2");

    expect(event.defaultPrevented).toBe(true);
    expect(root().dataset.mode).toBe("display");
    expect(input().hidden).toBe(true);
    expect(document.activeElement).toBe(display());
  });

  it("saves on Enter, updating display and dispatching change with previous", async () => {
    await mount();
    const changes: Array<{ value: string; previous: string }> = [];
    root().addEventListener("stimeo--editable:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    display().click();
    input().value = "Updated";
    key(input(), { key: "Enter" });
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Updated");
    expect(changes).toEqual([{ value: "Updated", previous: "Original" }]);
    expect(document.activeElement).toBe(display());
  });

  it("does not dispatch change when the value is unchanged", async () => {
    await mount();
    let fired = false;
    root().addEventListener("stimeo--editable:change", () => {
      fired = true;
    });
    display().click();
    key(input(), { key: "Enter" });
    expect(fired).toBe(false);
    expect(root().dataset.mode).toBe("display");
  });

  it("cancels on Escape, discarding edits and dispatching cancel", async () => {
    await mount();
    let cancelled = false;
    root().addEventListener("stimeo--editable:cancel", () => {
      cancelled = true;
    });
    display().click();
    input().value = "Throwaway";
    key(input(), { key: "Escape" });
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Original");
    expect(cancelled).toBe(true);
    expect(document.activeElement).toBe(display());
  });

  it("consumes the repeats of a held Escape without cancelling the edit", async () => {
    await mount();
    display().click();
    input().value = "Kept";
    expect(pressKey(input(), "Escape", { repeat: true }).defaultPrevented).toBe(true);
    expect(root().dataset.mode).toBe("editing");
    expect(input().value).toBe("Kept");

    pressKey(input(), "Escape");
    expect(root().dataset.mode).toBe("display");
  });

  it("yields an Enter a descendant widget already consumed", async () => {
    // The Enter commit path yields to a descendant that already claimed the key,
    // so a completion popup confirming its candidate does not also end the edit.
    // The claim comes from a capture-phase handler because the binding is on the
    // INPUT, which has no children.
    await mount();
    display().click();
    input().value = "Still editing";
    root().addEventListener("keydown", (event) => event.preventDefault(), { capture: true });

    const event = keyEvent("Enter", { bubbles: true, cancelable: true });
    const notCanceled = !pressKey(input(), event).defaultPrevented;

    expect(notCanceled).toBe(false); // the claim really took (a non-cancelable event would not)
    expect(root().dataset.mode).toBe("editing");
    expect(display().textContent).toBe("Original");
  });

  it("leaves an Escape an inner handler already owned", async () => {
    // The deepest handler that claims the press owns it, and this controller
    // yields in its Escape branch. Without that yield a nested overlay — a
    // combobox popup inside the edit row closing on its own Escape — would also
    // cancel the whole edit.
    //
    // The claim comes from a capture-phase handler because the only binding is
    // `keydown->…#onKeydown` on the INPUT, which has no children.
    await mount();
    display().click();
    input().value = "Kept";
    root().addEventListener("keydown", (event) => event.preventDefault(), { capture: true });

    const event = keyEvent("Escape", { bubbles: true, cancelable: true });
    const notCanceled = !pressKey(input(), event).defaultPrevented;

    expect(notCanceled).toBe(false); // the claim really took (a non-cancelable event would not)
    expect(root().dataset.mode).toBe("editing");
    expect(input().value).toBe("Kept");
  });

  it("consumes the F2 that enters edit mode", async () => {
    await mount();
    const event = keyEvent("F2", { bubbles: true, cancelable: true });
    pressKey(display(), event);
    expect(event.defaultPrevented).toBe(true);
    expect(root().dataset.mode).toBe("editing");
  });

  it("consumes the Enter that saves and the Escape that cancels", async () => {
    await mount();
    display().click();
    const saveKey = keyEvent("Enter", { bubbles: true, cancelable: true });
    pressKey(input(), saveKey);
    expect(saveKey.defaultPrevented).toBe(true);
    expect(root().dataset.mode).toBe("display");

    display().click();
    const cancelKey = keyEvent("Escape", { bubbles: true, cancelable: true });
    pressKey(input(), cancelKey);
    expect(cancelKey.defaultPrevented).toBe(true);
    expect(root().dataset.mode).toBe("display");
  });

  it("keeps editing when Escape cancels an IME conversion", async () => {
    await mount();
    display().click();
    input().value = "にほん";

    // Cancelling a conversion (isComposing keydown) must not discard the edit.
    key(input(), { key: "Escape", isComposing: true });
    expect(root().dataset.mode).toBe("editing");
    expect(input().value).toBe("にほん");

    // A composition tracked via lifecycle events must also shield keys that
    // omit the per-event signal (the Safari-shaped confirm quirk).
    input().dispatchEvent(new CompositionEvent("compositionstart"));
    key(input(), { key: "Escape" });
    expect(root().dataset.mode).toBe("editing");
    input().dispatchEvent(new CompositionEvent("compositionend"));

    // With the composition over, Escape cancels the edit as usual.
    key(input(), { key: "Escape" });
    expect(root().dataset.mode).toBe("display");
  });

  it("does not save when Enter confirms an IME candidate", async () => {
    await mount();
    display().click();
    input().value = "日本";

    key(input(), { key: "Enter", isComposing: true });
    expect(root().dataset.mode).toBe("editing");
    expect(display().textContent).toBe("Original");

    key(input(), { key: "Enter" });
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("日本");
  });

  it.each(["Enter", "Escape"])(
    "hands focus to the display before the input goes: %s",
    async (name) => {
      await mount();
      display().click();
      const seen: unknown[] = [];
      display().addEventListener("focus", () => seen.push(input().hidden));

      pressKey(input(), name);

      expect(input().hidden).toBe(true);
      expect(document.activeElement).toBe(display());
      expect(seen).toEqual([false]);
    },
  );

  it("goes on with an edit that a listener of the display's focus begins", async () => {
    await mount();
    display().click();
    display().addEventListener("focus", () => display().click(), { once: true });

    pressKey(input(), "Escape");

    expect(root().dataset.mode).toBe("editing");
    expect([display().hidden, input().hidden]).toEqual([true, false]);
  });

  it("saves on blur when submitOnBlur is true", async () => {
    await mount(true);
    display().click();
    input().value = "Blurred";
    input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Blurred");
  });

  it("keeps editing on blur when submitOnBlur is false", async () => {
    await mount(false);
    display().click();
    input().value = "Kept";
    input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(root().dataset.mode).toBe("editing");
  });

  // --- Multiline (<textarea>) variant -----------------------------------------

  const multilineMarkup = (submitOnBlur = true) => `
    <div data-controller="stimeo--editable"
         data-stimeo--editable-submit-on-blur-value="${submitOnBlur}">
      <button type="button" aria-label="Edit notes"
              data-stimeo--editable-target="display"
              data-action="click->stimeo--editable#edit
                           keydown->stimeo--editable#onDisplayKeydown">Original</button>
      <textarea aria-label="Notes" hidden
                data-stimeo--editable-target="input"
                data-action="keydown->stimeo--editable#onKeydown"></textarea>
    </div>`;

  const mountMultiline = async (submitOnBlur = true) => {
    document.body.innerHTML = multilineMarkup(submitOnBlur);
    application = Application.start();
    application.register("stimeo--editable", EditableController);
    await tick();
  };

  it("saves a multiline textarea on Ctrl+Enter, keeping line breaks", async () => {
    await mountMultiline();
    const changes: Array<{ value: string; previous: string }> = [];
    root().addEventListener("stimeo--editable:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    display().click();
    input().value = "Line 1\nLine 2";
    key(input(), { key: "Enter", ctrlKey: true });
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Line 1\nLine 2");
    expect(changes).toEqual([{ value: "Line 1\nLine 2", previous: "Original" }]);
  });

  it("saves a multiline textarea on Cmd+Enter (macOS) too", async () => {
    await mountMultiline();
    display().click();
    input().value = "Done on mac";
    key(input(), { key: "Enter", metaKey: true });
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Done on mac");
  });

  it("does not save a textarea on a bare Enter (lets the newline be inserted)", async () => {
    await mountMultiline();
    display().click();
    input().value = "Editing";
    key(input(), { key: "Enter" });
    expect(root().dataset.mode).toBe("editing");
  });

  // --- Declared value (`data-value`) ------------------------------------------

  const declaredMarkup = () => `
    <div data-controller="stimeo--editable">
      <button type="button" aria-label="Edit date"
              data-value="2026-08-23"
              data-stimeo--editable-target="display"
              data-action="click->stimeo--editable#edit"><span class="icon" aria-hidden="true">*</span>August 23, 2026</button>
      <input type="text" aria-label="Date" hidden
             data-stimeo--editable-target="input"
             data-action="keydown->stimeo--editable#onKeydown" />
    </div>`;

  it("edits the value a display declares, leaving its rendered text alone", async () => {
    // A display whose text renders the value (a formatted date, an icon beside a
    // label) declares the value itself. Seeding from the text would hand the
    // input `*August 23, 2026`, which `type="date"` sanitizes away entirely.
    document.body.innerHTML = declaredMarkup();
    application = Application.start();
    application.register("stimeo--editable", EditableController);
    await tick();

    const changes: Array<{ value: string; previous: string }> = [];
    root().addEventListener("stimeo--editable:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });

    display().click();
    expect(input().value).toBe("2026-08-23");

    input().value = "2026-09-01";
    key(input(), { key: "Enter" });

    expect(display().dataset.value).toBe("2026-09-01");
    expect(display().querySelector(".icon")).not.toBeNull();
    expect(display().textContent).toBe("*August 23, 2026");
    expect(changes).toEqual([{ value: "2026-09-01", previous: "2026-08-23" }]);
  });

  // --- Save / cancel / revert actions ------------------------------------------

  const withControlsMarkup = () => `
    <div data-controller="stimeo--editable">
      <button type="button" aria-label="Edit title"
              data-stimeo--editable-target="display"
              data-action="click->stimeo--editable#edit">Original</button>
      <input type="text" aria-label="Title" hidden
             data-stimeo--editable-target="input"
             data-action="keydown->stimeo--editable#onKeydown" />
      <button type="button" id="save" data-action="click->stimeo--editable#save">Save</button>
      <button type="button" id="cancel" data-action="click->stimeo--editable#cancel">Cancel</button>
      <button type="button" id="revert" data-action="click->stimeo--editable#revert">Revert</button>
    </div>`;

  const mountWithControls = async () => {
    document.body.innerHTML = withControlsMarkup();
    application = Application.start();
    application.register("stimeo--editable", EditableController);
    await tick();
  };
  const control = (id: string) => document.getElementById(id) as HTMLButtonElement;

  it("commits through the save action", async () => {
    await mountWithControls();
    display().click();
    input().value = "Updated";
    control("save").click();
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Updated");
    expect(document.activeElement).toBe(display());
  });

  it("discards through the cancel action", async () => {
    await mountWithControls();
    let cancelled = false;
    root().addEventListener("stimeo--editable:cancel", () => {
      cancelled = true;
    });
    display().click();
    input().value = "Throwaway";
    control("cancel").click();
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Original");
    expect(cancelled).toBe(true);
  });

  it("keeps editing while focus moves to a control beside the input", async () => {
    // The blur fires before the button's own click. Without the containment
    // check the commit would beat it, so Cancel would save what it discards.
    await mountWithControls();
    display().click();
    input().value = "Throwaway";
    input().dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: control("cancel") }),
    );
    expect(root().dataset.mode).toBe("editing");
    expect(display().textContent).toBe("Original");
  });

  const mousePress = (target: HTMLElement, type: string, pointerId = 1) => {
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, isPrimary: true, pointerType: "mouse", pointerId }),
    );
  };

  it.each([
    ["cancel", "Original", "cancel"],
    ["save", "Changed", "change"],
  ])(
    "lets %s handle a mouse press that blurs without a destination",
    async (action, value, event) => {
      await mountWithControls();
      const notifications: string[] = [];
      root().addEventListener("stimeo--editable:change", () => notifications.push("change"));
      root().addEventListener("stimeo--editable:cancel", () => notifications.push("cancel"));
      display().click();
      input().value = "Changed";

      mousePress(control(action), "pointerdown");
      input().blur();
      expect(root().dataset.mode).toBe("editing");
      expect(notifications).toEqual([]);

      mousePress(control(action), "pointerup");
      control(action).click();
      expect(display().textContent).toBe(value);
      expect(document.activeElement).toBe(display());
      expect(notifications).toEqual([event]);
    },
  );

  it.each(["pointercancel", "pointerup"])(
    "waits for an outside focus destination after %s inside without activation",
    async (end) => {
      await mountWithControls();
      const outside = document.createElement("button");
      document.body.append(outside);
      display().click();
      input().value = "Departed";

      mousePress(control("cancel"), "pointerdown");
      input().blur();
      mousePress(control("cancel"), end);
      expect(root().dataset.mode).toBe("editing");

      outside.focus();
      expect(root().dataset.mode).toBe("display");
      expect(display().textContent).toBe("Departed");
      expect(document.activeElement).toBe(outside);
    },
  );

  it("saves a mouse-induced blur when the matching press finishes outside", async () => {
    await mountWithControls();
    const outside = document.createElement("div");
    document.body.append(outside);
    display().click();
    input().value = "Departed";

    mousePress(control("cancel"), "pointerdown");
    input().blur();
    mousePress(outside, "pointerup", 2);
    expect(root().dataset.mode).toBe("editing");

    mousePress(outside, "pointerup");
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Departed");
    expect(document.activeElement).toBe(document.body);
  });

  it("saves a deferred blur on the next outside press after a cancelled press", async () => {
    await mountWithControls();
    const outside = document.createElement("div");
    document.body.append(outside);
    display().click();
    input().value = "Departed";

    mousePress(control("cancel"), "pointerdown");
    input().blur();
    mousePress(outside, "pointercancel");
    expect(root().dataset.mode).toBe("editing");

    mousePress(outside, "pointerdown");
    expect(display().textContent).toBe("Departed");
  });

  it("clears the deferred blur when focus returns inside the editor", async () => {
    await mountWithControls();
    const outside = document.createElement("div");
    document.body.append(outside);
    display().click();
    input().value = "Active";
    mousePress(control("cancel"), "pointerdown");
    input().blur();
    input().focus();

    mousePress(outside, "pointerup");
    expect(root().dataset.mode).toBe("editing");
    expect(document.activeElement).toBe(input());
  });

  it("saves a normal blur during an outside mouse press", async () => {
    await mountWithControls();
    const outside = document.createElement("button");
    document.body.append(outside);
    display().click();
    input().value = "Blurred";

    mousePress(outside, "pointerdown");
    input().blur();
    expect(display().textContent).toBe("Blurred");
  });

  it.each(["save", "cancel", "disconnect"])(
    "releases the document listeners on %s",
    async (end) => {
      await mountWithControls();
      const ledger = recordListeners();
      try {
        display().click();
        const editEvents = ["pointerdown", "pointerup", "pointercancel", "focusin"];
        const activeEvents = () =>
          ledger.live(document).filter((record) => editEvents.includes(record.type));
        expect(activeEvents().map((record) => record.type)).toEqual(editEvents);

        if (end === "disconnect") root().remove();
        else control(end).click();
        await tick();
        expect(activeEvents()).toEqual([]);
      } finally {
        ledger.restore();
      }
    },
  );

  it.each([{ pointerType: "touch" }, { isPrimary: false }, { button: 2 }])(
    "keeps normal blur saving after a press with %j",
    async (overrides) => {
      await mountWithControls();
      display().click();
      input().value = "Blurred";
      control("cancel").dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          ...overrides,
        }),
      );

      input().blur();
      expect(root().dataset.mode).toBe("display");
      expect(display().textContent).toBe("Blurred");
    },
  );

  it("drops an unresolved press and blur on disconnect", async () => {
    await mountWithControls();
    const editor = root();
    const outside = document.createElement("button");
    document.body.append(outside);
    display().click();
    input().value = "Before disconnect";
    mousePress(control("cancel"), "pointerdown");
    input().blur();

    editor.remove();
    await tick();
    outside.focus();
    expect(editor.querySelector("[data-stimeo--editable-target='display']")?.textContent).toBe(
      "Original",
    );
    document.body.prepend(editor);
    await tick();
    display().click();
    input().value = "New edit";
    input().blur();
    expect(display().textContent).toBe("New edit");
  });

  it("saves when focus leaves the editor entirely", async () => {
    await mountWithControls();
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    display().click();
    input().value = "Blurred";
    input().dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }));
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Blurred");
  });

  it("saves when focus leaves from a control beside the input", async () => {
    // Tabbing input → Cancel → out of the editor passes straight through the
    // button without activating it. The departure is watched on the controller
    // element, so it is seen from there too — binding the input alone would
    // strand the editor open with the edit neither saved nor discarded.
    await mountWithControls();
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    display().click();
    input().value = "Tabbed past";
    input().dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: control("cancel") }),
    );
    expect(root().dataset.mode).toBe("editing");

    control("cancel").dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }),
    );

    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Tabbed past");
  });

  it("puts back the value the last save replaced, and only once", async () => {
    await mountWithControls();
    display().click();
    input().value = "Rejected by the server";
    key(input(), { key: "Enter" });
    expect(display().textContent).toBe("Rejected by the server");

    control("revert").click();
    expect(display().textContent).toBe("Original");

    // A second undo has nothing left to undo.
    display().textContent = "Something else";
    control("revert").click();
    expect(display().textContent).toBe("Something else");
  });

  it("stays silent when it reverts", async () => {
    // A `change` here would re-enter the handler that asked for the undo.
    await mountWithControls();
    display().click();
    input().value = "Rejected";
    key(input(), { key: "Enter" });

    let events = 0;
    root().addEventListener("stimeo--editable:change", () => {
      events += 1;
    });
    root().addEventListener("stimeo--editable:cancel", () => {
      events += 1;
    });
    control("revert").click();
    expect(display().textContent).toBe("Original");
    expect(events).toBe(0);
  });

  it("has nothing to revert when no save changed anything", async () => {
    await mountWithControls();
    display().click();
    key(input(), { key: "Enter" });
    control("revert").click();
    expect(display().textContent).toBe("Original");
  });

  // --- Runtime target changes ---------------------------------------------------

  it("hides an editing control that renders after connect", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--editable">
        <button type="button" aria-label="Edit title"
                data-stimeo--editable-target="display"
                data-action="click->stimeo--editable#edit">Original</button>
      </div>`;
    application = Application.start();
    application.register("stimeo--editable", EditableController);
    await tick();

    const late = document.createElement("input");
    late.type = "text";
    late.setAttribute("data-stimeo--editable-target", "input");
    root().appendChild(late);
    await tick();

    expect(display().hidden).toBe(false);
    expect(input().hidden).toBe(true);
  });

  it("shows an editing control that replaces the live one mid-edit", async () => {
    // A server-rendered replacement arrives in its resting form, `hidden`. With
    // `submitOnBlur` off nothing else re-derives it, so both elements would be
    // hidden and no pointer or key could reach the widget again.
    await mount(false);
    display().click();
    input().value = "half typed";

    const fresh = document.createElement("input");
    fresh.type = "text";
    fresh.hidden = true;
    fresh.setAttribute("data-stimeo--editable-target", "input");
    fresh.setAttribute("data-action", "keydown->stimeo--editable#onKeydown");
    input().replaceWith(fresh);
    await tick();

    expect(root().dataset.mode).toBe("editing");
    expect(input().hidden).toBe(false);
    expect(display().hidden).toBe(true);
  });

  it("moves composition tracking to an input that replaces the live one mid-composition", async () => {
    await mount(false);
    display().click();
    input().dispatchEvent(new CompositionEvent("compositionstart"));

    const fresh = document.createElement("input");
    fresh.type = "text";
    fresh.hidden = true;
    fresh.setAttribute("data-stimeo--editable-target", "input");
    fresh.setAttribute("data-action", "keydown->stimeo--editable#onKeydown");
    input().replaceWith(fresh);
    await tick();

    fresh.dispatchEvent(new CompositionEvent("compositionstart"));
    key(fresh, { key: "Escape" });
    expect(root().dataset.mode).toBe("editing");

    // Removing an input drops its composition, so once the fresh input's own
    // composition ends, Escape cancels.
    fresh.dispatchEvent(new CompositionEvent("compositionend"));
    key(fresh, { key: "Escape" });
    expect(root().dataset.mode).toBe("display");
  });

  // Target callbacks are driven directly so observer delivery cannot decide
  // whether a released field still shields the editor's keyboard commands.
  it("ignores composition on a released input while tracking its replacement", async () => {
    await mount(false);
    display().click();
    const departed = input();
    const fresh = departed.cloneNode(true) as HTMLInputElement;
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--editable",
    ) as EditableController;
    departed.removeAttribute("data-stimeo--editable-target");
    departed.after(fresh);
    controller.inputTargetDisconnected(departed);
    controller.inputTargetConnected(fresh);
    fresh.value = "Updated";

    departed.focus();
    departed.dispatchEvent(new CompositionEvent("compositionstart"));
    fresh.focus();
    controller.onKeydown(keyEvent("Enter"));

    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Updated");

    controller.edit();
    fresh.value = "Confirmed";
    fresh.dispatchEvent(new CompositionEvent("compositionstart"));
    controller.onKeydown(keyEvent("Enter"));
    expect(root().dataset.mode).toBe("editing");
    expect(display().textContent).toBe("Updated");

    fresh.dispatchEvent(new CompositionEvent("compositionend"));
    controller.onKeydown(keyEvent("Enter"));
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Confirmed");
  });

  it("hides a display element that replaces the live one mid-edit", async () => {
    await mount(false);
    display().click();

    const fresh = document.createElement("button");
    fresh.type = "button";
    fresh.setAttribute("aria-label", "Edit title");
    fresh.setAttribute("data-stimeo--editable-target", "display");
    fresh.setAttribute("data-action", "click->stimeo--editable#edit");
    fresh.textContent = "Original";
    display().replaceWith(fresh);
    await tick();

    expect(display().hidden).toBe(true);
    expect(input().hidden).toBe(false);
  });

  it("hides a display element that arrives mid-edit where there was none", async () => {
    await mount(false);
    display().click();
    display().remove();
    await tick();

    // Nothing departs here, so the arrival is the only callback that can hide it.
    const late = document.createElement("button");
    late.type = "button";
    late.setAttribute("aria-label", "Edit title");
    late.setAttribute("data-stimeo--editable-target", "display");
    late.textContent = "Original";
    root().prepend(late);
    await tick();

    expect(late.hidden).toBe(true);
    expect(input().hidden).toBe(false);
  });

  it("hides a display element that stays mid-edit after an earlier one leaves", async () => {
    await mount(false);
    display().click();
    const original = display();
    const successor = original.cloneNode(true) as HTMLElement;
    successor.hidden = false;
    original.after(successor);
    await tick();
    original.remove();
    await tick();

    expect(display()).toBe(successor);
    expect(successor.hidden).toBe(true);
    expect(input().hidden).toBe(false);
  });

  it("says nothing when it re-derives a display element left behind", async () => {
    await mount(false);
    display().click();
    const outcomes: string[] = [];
    const listening = new AbortController();
    for (const type of [
      "stimeo--editable:change",
      "stimeo--editable:cancel",
      "stimeo--editable:reconcile",
      "change",
    ]) {
      document.addEventListener(type, () => outcomes.push(type), { signal: listening.signal });
    }
    const original = display();
    const successor = original.cloneNode(true) as HTMLElement;
    successor.hidden = false;
    original.after(successor);
    await tick();
    original.remove();
    await tick();
    listening.abort();

    expect(successor.hidden).toBe(true);
    expect(outcomes).toEqual([]);
    expect(root().dataset.mode).toBe("editing");
  });

  it("keeps the editing control shown when its only display element leaves", async () => {
    await mount(false);
    display().click();
    const leaving = display();
    leaving.remove();
    await tick();
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--editable",
    ) as EditableController;

    expect(() => controller.displayTargetDisconnected(leaving)).not.toThrow();
    expect(input().hidden).toBe(false);
  });

  it("hides an editing control that stays outside edit mode after an earlier one leaves", async () => {
    await mount();
    const original = input();
    const successor = original.cloneNode(true) as HTMLInputElement;
    successor.hidden = false;
    original.after(successor);
    await tick();
    original.remove();
    await tick();

    expect(input()).toBe(successor);
    expect(successor.hidden).toBe(true);
    expect(display().hidden).toBe(false);
  });

  it("says nothing when it re-derives an editing control left behind", async () => {
    await mount();
    const outcomes: string[] = [];
    const listening = new AbortController();
    for (const type of [
      "stimeo--editable:change",
      "stimeo--editable:cancel",
      "stimeo--editable:reconcile",
      "change",
    ]) {
      document.addEventListener(type, () => outcomes.push(type), { signal: listening.signal });
    }
    const original = input();
    const successor = original.cloneNode(true) as HTMLInputElement;
    successor.hidden = false;
    original.after(successor);
    await tick();
    original.remove();
    await tick();
    listening.abort();

    expect(successor.hidden).toBe(true);
    expect(outcomes).toEqual([]);
    expect(root().dataset.mode).toBe("display");
  });

  it("keeps the display element shown when its only editing control leaves", async () => {
    await mount();
    const leaving = input();
    leaving.remove();
    await tick();
    const controller = application.getControllerForElementAndIdentifier(
      root(),
      "stimeo--editable",
    ) as EditableController;

    expect(() => controller.inputTargetDisconnected(leaving)).not.toThrow();
    expect(display().hidden).toBe(false);
  });

  describe("an edit whose input is no longer the first", () => {
    /** Another input, waiting behind or put ahead of the one in use. */
    const another = (place: "after" | "before") => {
      const added = input().cloneNode() as HTMLInputElement;
      added.value = "From the page";
      input()[place](added);
      return added;
    };
    const editor = () =>
      application.getControllerForElementAndIdentifier(
        root(),
        "stimeo--editable",
      ) as EditableController;
    const saved: unknown[] = [];
    const listens = () => {
      saved.length = 0;
      root().addEventListener("stimeo--editable:change", (event) =>
        saved.push((event as CustomEvent).detail),
      );
    };

    it("goes on in the input that is first again after the one behind it took the edit", async () => {
      await mount();
      const first = input();
      const behind = another("after");
      await tick();
      listens();

      withoutAttribute(first, "data-stimeo--editable-target", () => editor().edit());
      await tick();

      expect(first.hidden).toBe(false);
      expect(behind.hidden).toBe(true);
      expect(first.value).toBe("Original");
      expect(document.activeElement).toBe(first);
      expect([first.selectionStart, first.selectionEnd]).toEqual([0, "Original".length]);
      editor().save();
      expect(display().textContent).toBe("Original");
      expect(saved).toEqual([]);
    });

    it("carries the draft, its selection and the focus to an input put ahead of it, without a scroll", async () => {
      await mount();
      display().click();
      const draft = input();
      draft.value = "Draft title";
      draft.setSelectionRange(2, 5, "backward");
      listens();

      const ahead = another("before");
      ahead.hidden = true;
      const hiddenAtFocus: HTMLElement["hidden"][] = [];
      ahead.addEventListener("focus", () => hiddenAtFocus.push(ahead.hidden));
      const focus = vi.spyOn(ahead, "focus");
      await tick();

      expect(hiddenAtFocus).toEqual([false]);
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
      expect(ahead.value).toBe("Draft title");
      expect([ahead.selectionStart, ahead.selectionEnd, ahead.selectionDirection]).toEqual([
        2,
        5,
        "backward",
      ]);
      expect(document.activeElement).toBe(ahead);
      expect(root().dataset.mode).toBe("editing");
      editor().save();
      expect(saved).toEqual([{ value: "Draft title", previous: "Original" }]);
      expect(display().textContent).toBe("Draft title");
    });

    it("carries the draft to the input that stays once the one being edited leaves", async () => {
      await mount(false);
      const behind = another("after");
      await tick();
      display().click();
      const draft = input();
      draft.value = "Draft title";

      draft.remove();
      await tick();

      expect(input()).toBe(behind);
      expect(behind.value).toBe("Draft title");
      expect(document.activeElement).toBe(behind);
    });

    it("carries the draft to an input that arrives after the one being edited left", async () => {
      await mount(false);
      const late = input().cloneNode() as HTMLInputElement;
      late.value = "From the page";
      display().click();
      input().value = "Draft title";
      input().remove();
      await tick();
      expect(root().dataset.mode).toBe("editing");

      root().append(late);
      await tick();

      expect(late.value).toBe("Draft title");
      expect(late.hidden).toBe(false);
    });

    it.each([
      ["with nothing saved on blur", false],
      ["with the blur of an inner press still open", true],
    ])("leaves the focus where the user took it, %s", async (_name, submitOnBlur) => {
      await mount(submitOnBlur);
      display().click();
      const draft = input();
      draft.value = "Draft title";
      if (submitOnBlur) mousePress(root(), "pointerdown");
      draft.blur();
      await tick();

      const next = draft.cloneNode() as HTMLInputElement;
      draft.replaceWith(next);
      await tick();

      expect(root().dataset.mode).toBe("editing");
      expect(next.value).toBe("Draft title");
      expect(document.activeElement).toBe(document.body);
    });

    it("takes the focus along again once the user is back in the input", async () => {
      await mount(false);
      display().click();
      const draft = input();
      draft.blur();
      await tick();
      draft.focus();

      const next = draft.cloneNode() as HTMLInputElement;
      draft.replaceWith(next);
      await tick();

      expect(document.activeElement).toBe(next);
    });

    it("takes the focus along from an input the page gave the focus to", async () => {
      await mount(false);
      display().click();
      const draft = input();
      draft.blur();
      await tick();
      const [next, last] = [draft.cloneNode(), draft.cloneNode()] as HTMLInputElement[];
      draft.replaceWith(next as HTMLInputElement);
      next?.focus();
      await tick();

      next?.replaceWith(last as HTMLInputElement);
      await tick();

      expect(document.activeElement).toBe(last);
    });

    it("leaves the focus alone after an input that never had it", async () => {
      await mount(false);
      const elsewhere = document.createElement("button");
      document.body.append(elsewhere);
      display().click();
      const draft = input();
      const [next, last] = [draft.cloneNode(), draft.cloneNode()] as HTMLInputElement[];
      draft.remove();
      await tick();
      elsewhere.focus();
      root().append(next as HTMLInputElement);
      await tick();
      elsewhere.blur();

      next?.replaceWith(last as HTMLInputElement);
      await tick();

      expect(input()).toBe(last);
      expect(document.activeElement).toBe(document.body);
    });

    it("takes the focus along from an input that reports its departure as it is removed", async () => {
      await mount(false);
      display().click();
      await tick();
      const draft = input();
      const next = draft.cloneNode() as HTMLInputElement;

      draft.dispatchEvent(new FocusEvent("blur"));
      draft.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      draft.replaceWith(next);
      await tick();

      expect(document.activeElement).toBe(next);
    });

    describe("when the page redraws the input as it loses the focus", () => {
      const elsewhere = () => document.getElementById("elsewhere") as HTMLElement;

      /** Mounts an edit with a draft, behind the page's own listener on `target`. */
      const redrawn = async (
        target: Window | Document,
        submitOnBlur: boolean,
        redraw = (draft: HTMLInputElement) => draft.replaceWith(draft.cloneNode()),
      ) => {
        const listening = new AbortController();
        target.addEventListener(
          "blur",
          ({ target: draft }) => {
            if (draft instanceof HTMLInputElement) redraw(draft);
          },
          { capture: true, signal: listening.signal },
        );
        await mount(submitOnBlur);
        root().insertAdjacentHTML("afterend", '<button id="elsewhere"></button>');
        display().click();
        input().value = "Draft title";
        listens();
        return listening;
      };

      const expectLeft = (submitOnBlur: boolean) => {
        expect(root().dataset.mode).toBe(submitOnBlur ? "display" : "editing");
        expect(saved).toEqual(submitOnBlur ? [{ value: "Draft title", previous: "Original" }] : []);
        expect(input().value).toBe("Draft title");
      };

      it.each([
        ["window", true],
        ["window", false],
        ["document", true],
        ["document", false],
      ] as const)(
        "answers a departure heard on the %s first (submitOnBlur %s)",
        async (on, submitOnBlur) => {
          const listening = await redrawn(on === "window" ? window : document, submitOnBlur);

          elsewhere().focus();
          await tick();
          listening.abort();

          expect(document.activeElement).toBe(elsewhere());
          expectLeft(submitOnBlur);
        },
      );

      it.each([
        ["window", true],
        ["window", false],
        ["document", true],
        ["document", false],
      ] as const)(
        "takes no focus back from nowhere, heard on the %s first (submitOnBlur %s)",
        async (on, submitOnBlur) => {
          const listening = await redrawn(on === "window" ? window : document, submitOnBlur);

          input().blur();
          await tick();
          listening.abort();

          expect(document.activeElement).toBe(document.body);
          expectLeft(submitOnBlur);
        },
      );

      it.each(["window", "document"] as const)(
        "goes on editing at a control inside it, heard on the %s first",
        async (on) => {
          const listening = await redrawn(on === "window" ? window : document, true);
          root().insertAdjacentHTML("beforeend", '<button id="inside"></button>');
          const inside = document.getElementById("inside") as HTMLElement;

          inside.focus();
          await tick();
          listening.abort();

          expect(document.activeElement).toBe(inside);
          expectLeft(false);
        },
      );

      it.each([[true], [false]])(
        "leaves the focus away from an input that comes later (submitOnBlur %s)",
        async (submitOnBlur) => {
          const listening = await redrawn(document, submitOnBlur, (draft) => draft.remove());
          const next = input().cloneNode() as HTMLInputElement;

          input().blur();
          await tick();
          expect(saved).toHaveLength(submitOnBlur ? 1 : 0);
          root().append(next);
          await tick();
          listening.abort();

          expect(document.activeElement).toBe(document.body);
          expect(root().dataset.mode).toBe(submitOnBlur ? "display" : "editing");
          expect(display().textContent).toBe(submitOnBlur ? "Draft title" : "Original");
          expect(saved).toHaveLength(submitOnBlur ? 1 : 0);
        },
      );

      /**
       * Hands the controller a `blur` that reaches the window after its input was redrawn. The
       * event's own target there is not the input, as it is not for one inside a shadow root.
       */
      const lateBlur = (from: Element, relatedTarget: Element | null) => {
        const event = new FocusEvent("blur", { relatedTarget });
        event.composedPath = () => [from, window];
        window.dispatchEvent(event);
      };

      it.each([
        [true, "a control"],
        [true, "nowhere"],
        [false, "a control"],
        [false, "nowhere"],
      ] as const)(
        "sends the focus it carried over on (submitOnBlur %s, to %s)",
        async (submitOnBlur, to) => {
          const listening = await redrawn(document, submitOnBlur, () => {});
          const draft = input();
          const next = draft.cloneNode() as HTMLInputElement;
          draft.replaceWith(next);
          await tick();
          expect(document.activeElement).toBe(next);

          lateBlur(draft, to === "nowhere" ? null : elsewhere());
          await tick();
          listening.abort();

          expect(document.activeElement).toBe(to === "nowhere" ? document.body : elsewhere());
          expectLeft(submitOnBlur);
        },
      );

      it("keeps the focus of the next edit from an input an earlier one lost", async () => {
        const listening = await redrawn(document, false, () => {});
        const draft = input();
        draft.replaceWith(draft.cloneNode());
        await tick();
        editor().save();
        editor().edit();

        lateBlur(draft, elsewhere());
        listening.abort();

        expect(document.activeElement).toBe(input());
        expect(root().dataset.mode).toBe("editing");
      });

      it.each(["the same input", "another input"])(
        "leaves alone the edit a listener of change starts in %s",
        async (where) => {
          const listening = await redrawn(document, true, () => {});
          const draft = input();
          draft.replaceWith(draft.cloneNode());
          await tick();
          const carried = input();
          root().addEventListener(
            "stimeo--editable:change",
            () => {
              if (where === "another input") carried.replaceWith(carried.cloneNode());
              editor().edit();
            },
            { once: true },
          );

          lateBlur(draft, elsewhere());
          await tick();
          listening.abort();

          expect(root().dataset.mode).toBe("editing");
          expect(saved).toEqual([{ value: "Draft title", previous: "Original" }]);
        },
      );

      it("waits for the press that took the focus when it ends in the same task", async () => {
        const listening = await redrawn(document, true);

        mousePress(root(), "pointerdown");
        input().blur();
        mousePress(root(), "pointerup");
        await tick();
        listening.abort();
        expectLeft(false);

        elsewhere().focus();
        expectLeft(true);
      });

      it("carries the focus the page put back into the input it redrew", async () => {
        const listening = await redrawn(document, false, (draft) => {
          const next = draft.cloneNode() as HTMLInputElement;
          draft.replaceWith(next);
          next.focus();
        });
        input().blur();
        await tick();
        listening.abort();
        const returned = input();
        expect(document.activeElement).toBe(returned);

        const next = returned.cloneNode() as HTMLInputElement;
        returned.replaceWith(next);
        await tick();

        expect(document.activeElement).toBe(next);
        expect(next.value).toBe("Draft title");
      });

      it("saves nothing of the next edit, which the page cancels before its departure is judged", async () => {
        let takesAway = false;
        const listening = await redrawn(document, true, (draft) => {
          if (takesAway) draft.remove();
        });
        const draft = input();
        draft.blur();
        expectLeft(true);

        // Runs before the second departure is judged, and after the look the first edit had pending.
        setTimeout(() => editor().cancel(), 0);
        editor().edit();
        draft.value = "Next title";
        takesAway = true;
        draft.blur();
        await tick();
        listening.abort();

        expect(root().dataset.mode).toBe("display");
        expect(display().textContent).toBe("Draft title");
        expect(saved).toHaveLength(1);
      });

      it("leaves no timer behind when it disconnects as the input loses the focus", async () => {
        await mount(false);
        display().click();
        vi.useFakeTimers();
        try {
          input().blur();
          expect(vi.getTimerCount()).toBe(1);

          editor().disconnect();

          expect(vi.getTimerCount()).toBe(0);
        } finally {
          vi.useRealTimers();
        }
      });

      describe("inside a shadow root", () => {
        const shadow = () => document.getElementById("host")?.shadowRoot as ShadowRoot;
        const inShadow = (selector: string) => shadow().querySelector(selector) as HTMLElement;
        const field = () => inShadow("input") as HTMLInputElement;
        const near = () => inShadow("#near");

        /** Reports a move between two elements of the shadow root nowhere outside it. */
        const keepInside = (event: FocusEvent) => {
          const { target, relatedTarget, type, bubbles } = event;
          const inside = (node: EventTarget | null) =>
            node instanceof Node && node.getRootNode() === shadow();
          if (!event.composed || !inside(target) || !inside(relatedTarget)) return;
          event.stopImmediatePropagation();
          target?.dispatchEvent(new FocusEvent(type, { relatedTarget, bubbles }));
        };

        const mountInShadow = async (submitOnBlur: boolean) => {
          const content = document.createElement("div");
          content.innerHTML = `${markup(submitOnBlur)}<button id="near"></button>`;
          document.body.innerHTML = '<div id="host"></div><button id="elsewhere"></button>';
          document.getElementById("host")?.attachShadow({ mode: "open" }).append(content);
          application = Application.start(content);
          application.register("stimeo--editable", EditableController);
          await tick();
          inShadow("button").click();
          field().value = "Draft title";
        };

        beforeEach(() => {
          for (const type of ["blur", "focusout", "focus", "focusin"] as const) {
            window.addEventListener(type, keepInside, { capture: true });
          }
        });

        afterEach(() => {
          for (const type of ["blur", "focusout", "focus", "focusin"] as const) {
            window.removeEventListener(type, keepInside, { capture: true });
          }
        });

        it.each([[true], [false]])(
          "answers a move to its neighbour from an input redrawn on blur (submitOnBlur %s)",
          async (submitOnBlur) => {
            await mountInShadow(submitOnBlur);
            const draft = field();
            draft.addEventListener("blur", () => draft.replaceWith(draft.cloneNode()));

            near().focus();
            await tick();

            expect(shadow().activeElement).toBe(near());
            expect(inShadow("[data-mode]").dataset.mode).toBe(submitOnBlur ? "display" : "editing");
            expect(inShadow("button").textContent).toBe(submitOnBlur ? "Draft title" : "Original");
            expect(field().value).toBe("Draft title");
          },
        );

        it.each(["near", "elsewhere"])(
          "carries the focus the user brought back from #%s over two swaps",
          async (id) => {
            await mountInShadow(false);
            (id === "near" ? near() : elsewhere()).focus();
            await tick();
            field().focus();

            for (const _swap of ["first", "second"]) {
              field().replaceWith(field().cloneNode());
              await tick();

              expect(shadow().activeElement).toBe(field());
              expect(field().value).toBe("Draft title");
            }
          },
        );
      });

      it("goes on editing when another element away from the page loses the focus", async () => {
        const listening = await redrawn(document, true, () => {});

        lateBlur(document.createElement("input"), elsewhere());
        listening.abort();

        expect(document.activeElement).toBe(input());
        expect(root().dataset.mode).toBe("editing");
      });
    });

    it("carries nothing over a disconnection to an input swapped in meanwhile", async () => {
      await mount(false);
      display().click();
      const draft = input();
      draft.value = "Draft title";
      const element = root();
      element.remove();
      await tick();
      const next = draft.cloneNode() as HTMLInputElement;
      next.value = "From the page";
      const focused = vi.fn();
      next.addEventListener("focusin", focused);
      draft.replaceWith(next);

      document.body.append(element);
      await tick();

      expect(focused).not.toHaveBeenCalled();
      expect(next.value).toBe("From the page");
      expect(root().dataset.mode).toBe("display");
    });

    it("saves the draft while its attribute is away and the input behind it is first", async () => {
      await mount();
      const first = input();
      another("after");
      await tick();
      display().click();
      first.value = "Draft title";
      listens();

      withoutAttribute(first, "data-stimeo--editable-target", () => editor().save());
      await tick();

      expect(display().textContent).toBe("Draft title");
      expect(saved).toEqual([{ value: "Draft title", previous: "Original" }]);
    });

    it("answers Enter as a multi-line input does while the input behind it is first", async () => {
      await mount();
      const first = document.createElement("textarea");
      first.setAttribute("data-stimeo--editable-target", "input");
      input().before(first);
      await tick();
      display().click();
      first.value = "Draft title";

      withoutAttribute(first, "data-stimeo--editable-target", () => {
        const enter = keyEvent("Enter");
        Object.defineProperty(enter, "target", { value: first });
        editor().onKeydown(enter);
        expect(enter.defaultPrevented).toBe(false);
      });

      expect(root().dataset.mode).toBe("editing");
    });

    it.each([
      ["text", "number"],
      ["number", "text"],
      ["number", "number"],
    ])("carries the draft from a %s input to a %s one", async (from, to) => {
      await mount();
      display().click();
      input().type = from;
      input().value = "42";
      const ahead = input().cloneNode() as HTMLInputElement;
      ahead.type = to;
      const select = vi.spyOn(ahead, "setSelectionRange");

      input().before(ahead);
      await tick();

      expect(ahead.value).toBe("42");
      expect(document.activeElement).toBe(ahead);
      expect(root().dataset.mode).toBe("editing");
      expect(select).not.toHaveBeenCalled();
    });

    it("leaves the focus where the user moved it once the input being edited has left", async () => {
      await mount(false);
      const elsewhere = document.createElement("button");
      root().append(elsewhere);
      const behind = another("after");
      await tick();
      display().click();
      input().value = "Draft title";
      elsewhere.focus();

      input().remove();
      await tick();

      expect(behind.value).toBe("Draft title");
      expect(document.activeElement).toBe(elsewhere);
    });

    it("shows the saved value on the display that is first again", async () => {
      await mount();
      const first = display();
      first.after(first.cloneNode(true));
      await tick();
      first.click();
      input().value = "Saved title";

      withoutAttribute(first, "data-stimeo--editable-target", () => editor().save());
      await tick();

      expect(display()).toBe(first);
      expect(first.textContent).toBe("Saved title");
      expect(first.hidden).toBe(false);
    });

    it("leaves the focus where the user moved it", async () => {
      await mount(false);
      const elsewhere = document.createElement("button");
      root().append(elsewhere);
      display().click();
      input().value = "Draft title";
      elsewhere.focus();

      const ahead = another("before");
      await tick();

      expect(ahead.value).toBe("Draft title");
      expect(document.activeElement).toBe(elsewhere);
    });

    it("leaves the input being edited alone while it stays the first", async () => {
      await mount();
      display().click();
      const select = vi.spyOn(input(), "setSelectionRange");

      display().after(display().cloneNode(true));
      await tick();

      expect(select).not.toHaveBeenCalled();
    });

    it("writes nothing into an input put ahead outside an edit", async () => {
      await mount();
      display().click();
      input().value = "Draft title";
      editor().cancel();

      const ahead = another("before");
      await tick();

      expect(ahead.value).toBe("From the page");
      expect(ahead.hidden).toBe(true);
    });

    it("seeds the next edit from the display in an input that took the place of another", async () => {
      await mount();
      display().click();
      input().value = "Draft title";
      editor().cancel();
      const ahead = another("before");

      editor().edit();
      await tick();

      expect(ahead.value).toBe("Original");
      expect(ahead.hidden).toBe(false);
    });
  });

  describe("targets that stop resolving", () => {
    /** Drops only the target token from `element`, which stays where it is. */
    const dropToken = async (element: HTMLElement) => {
      element.removeAttribute("data-stimeo--editable-target");
      await tick();
    };

    it("removes the hidden it wrote on a display element that stops being one mid-edit", async () => {
      await mount(false);
      display().click();
      const departed = display();
      expect(departed.hidden).toBe(true);
      const outcomes: string[] = [];
      for (const type of ["stimeo--editable:change", "stimeo--editable:cancel", "change"]) {
        root().addEventListener(type, () => outcomes.push(type));
      }

      await dropToken(departed);

      expect(departed.hasAttribute("hidden")).toBe(false);
      expect(root().dataset.mode).toBe("editing");
      expect(outcomes).toEqual([]);
    });

    it("gives a display element authored hidden its hidden back once it stops being one", async () => {
      document.body.innerHTML = markup().replace(
        'type="button" aria-label',
        'type="button" hidden aria-label',
      );
      application = Application.start();
      application.register("stimeo--editable", EditableController);
      await tick();
      const departed = display();
      expect(departed.hidden).toBe(false);

      await dropToken(departed);

      expect(departed.hidden).toBe(true);
    });

    it("gives the departed display element its own hidden back while the one that stays follows the mode", async () => {
      await mount(false);
      const original = display();
      const successor = original.cloneNode(true) as HTMLElement;
      original.after(successor);
      await tick();
      display().click();
      expect([original.hidden, successor.hidden]).toEqual([true, false]);

      await dropToken(original);

      expect(display()).toBe(successor);
      expect(original.hidden).toBe(false);
      expect(successor.hidden).toBe(true);
    });

    it("keeps a hidden the page wrote on a display element after the last write", async () => {
      await mount();
      const departed = display();
      departed.hidden = true;

      await dropToken(departed);

      expect(departed.hidden).toBe(true);
    });

    it("gives an editing control that stops being one back the hidden it was authored with", async () => {
      await mount(false);
      display().click();
      const departed = input();
      expect(departed.hidden).toBe(false);

      await dropToken(departed);

      expect(departed.hidden).toBe(true);
    });

    it("removes the hidden it wrote on an editing control authored without one", async () => {
      document.body.innerHTML = markup().replace('aria-label="Title" hidden', 'aria-label="Title"');
      application = Application.start();
      application.register("stimeo--editable", EditableController);
      await tick();
      const departed = input();
      expect(departed.hidden).toBe(true);

      await dropToken(departed);

      expect(departed.hasAttribute("hidden")).toBe(false);
    });

    it("gives the departed editing control its own hidden back while the one that stays follows the mode", async () => {
      await mount(false);
      const original = input();
      const successor = original.cloneNode(true) as HTMLInputElement;
      original.after(successor);
      await tick();
      display().click();
      expect([original.hidden, successor.hidden]).toEqual([false, true]);

      await dropToken(original);

      expect(input()).toBe(successor);
      expect(original.hidden).toBe(true);
      expect(successor.hidden).toBe(false);
    });

    it("keeps a hidden the page wrote on an editing control after the last write", async () => {
      await mount();
      const departed = input();
      departed.hidden = false;

      await dropToken(departed);

      expect(departed.hidden).toBe(false);
    });

    it("keeps the mode on a display element and an editing control that move within the editor", async () => {
      await mount(false);
      display().click();
      const [movingDisplay, movingInput] = [display(), input()];

      root().append(movingDisplay, movingInput);
      await tick();

      expect([display(), input()]).toEqual([movingDisplay, movingInput]);
      expect([movingDisplay.hidden, movingInput.hidden]).toEqual([true, false]);
    });

    it("gives both elements their own hidden back when the editor loses its controller", async () => {
      await mount(false);
      display().click();
      const [departedDisplay, departedInput] = [display(), input()];

      root().removeAttribute("data-controller");
      await tick();

      expect(departedDisplay.hasAttribute("hidden")).toBe(false);
      expect(departedInput.hidden).toBe(true);
    });

    it("keeps what it wrote on both elements when the whole editor leaves the page", async () => {
      await mount(false);
      display().click();
      const [keptDisplay, keptInput] = [display(), input()];

      root().remove();
      await tick();

      expect([keptDisplay.hidden, keptInput.hidden]).toEqual([true, false]);
    });

    it("writes nothing onto either element while Stimulus tears the controller down", async () => {
      await mount();
      expect([display().hidden, input().hidden]).toEqual([false, true]);
      // Values the page wrote after the last write stay where they were left.
      display().hidden = true;
      input().hidden = false;

      application.unload("stimeo--editable");

      expect([display().hidden, input().hidden]).toEqual([true, false]);
    });
  });

  it("still reports the outcome when the display element is gone", async () => {
    await mount();
    display().click();
    input().value = "typed";
    display().remove();
    await tick();

    const changes: Array<{ value: string; previous: string }> = [];
    root().addEventListener("stimeo--editable:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    key(input(), { key: "Enter" });
    expect(changes).toEqual([{ value: "typed", previous: "Original" }]);
    expect(root().dataset.mode).toBe("display");
  });

  it("still announces a cancel when the display element is gone", async () => {
    await mount();
    display().click();
    display().remove();
    await tick();

    let cancelled = false;
    root().addEventListener("stimeo--editable:cancel", () => {
      cancelled = true;
    });
    key(input(), { key: "Escape" });
    expect(cancelled).toBe(true);
    expect(root().dataset.mode).toBe("display");
  });

  it("still saves on blur when the display element is gone", async () => {
    await mount(true);
    display().click();
    input().value = "typed";
    display().remove();
    await tick();

    const changes: Array<{ value: string; previous: string }> = [];
    root().addEventListener("stimeo--editable:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });
    input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(changes).toEqual([{ value: "typed", previous: "Original" }]);
    expect(root().dataset.mode).toBe("display");
  });

  // --- Guards outside edit mode --------------------------------------------------

  it("does nothing when the editing control has not rendered yet", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--editable">
        <button type="button" aria-label="Edit title"
                data-stimeo--editable-target="display"
                data-action="click->stimeo--editable#edit">Original</button>
      </div>`;
    application = Application.start();
    application.register("stimeo--editable", EditableController);
    await tick();

    expect(() => display().click()).not.toThrow();
    expect(root().dataset.mode).toBe("display");
    expect(display().hidden).toBe(false);
  });

  it("ignores an Enter that reaches the input outside edit mode", async () => {
    await mount();
    let fired = false;
    root().addEventListener("stimeo--editable:change", () => {
      fired = true;
    });
    input().hidden = false;
    input().value = "never typed";
    key(input(), { key: "Enter" });
    expect(fired).toBe(false);
    expect(display().textContent).toBe("Original");
  });

  it("ignores an Escape that reaches the input outside edit mode", async () => {
    await mount();
    let cancelled = false;
    root().addEventListener("stimeo--editable:cancel", () => {
      cancelled = true;
    });
    input().hidden = false;
    key(input(), { key: "Escape" });
    expect(cancelled).toBe(false);
  });

  // --- Contract details ----------------------------------------------------------

  it("saves on blur with no attribute written, taking the declared default", async () => {
    document.body.innerHTML = `
      <div data-controller="stimeo--editable">
        <button type="button" aria-label="Edit title"
                data-stimeo--editable-target="display"
                data-action="click->stimeo--editable#edit">Original</button>
        <input type="text" aria-label="Title" hidden
               data-stimeo--editable-target="input"
               data-action="keydown->stimeo--editable#onKeydown" />
      </div>`;
    application = Application.start();
    application.register("stimeo--editable", EditableController);
    await tick();

    display().click();
    input().value = "Blurred";
    input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(root().dataset.mode).toBe("display");
    expect(display().textContent).toBe("Blurred");
  });

  it("carries an empty detail on cancel", async () => {
    await mount();
    const details: unknown[] = [];
    root().addEventListener("stimeo--editable:cancel", (event) => {
      details.push((event as CustomEvent).detail);
    });
    display().click();
    key(input(), { key: "Escape" });
    expect(details).toEqual([{}]);
  });

  it("selects the seeded text so typing replaces it", async () => {
    await mount();
    display().click();
    expect(input().selectionStart).toBe(0);
    expect(input().selectionEnd).toBe("Original".length);
  });

  it("leaves focus where the user moved it when blur saves", async () => {
    await mount(true);
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    display().click();
    input().value = "Blurred";
    outside.focus();
    input().dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }));
    expect(root().dataset.mode).toBe("display");
    expect(document.activeElement).not.toBe(display());
  });

  it("stores what it shows, so re-committing an untouched value changes nothing", async () => {
    // The seed, the stored value, and the detail all pass through the same
    // normalization; otherwise a padded value silently rewrites the display
    // while reporting that nothing changed.
    await mount();
    const changes: Array<{ value: string; previous: string }> = [];
    root().addEventListener("stimeo--editable:change", (event) => {
      changes.push((event as CustomEvent).detail);
    });

    display().click();
    input().value = "  Padded  ";
    key(input(), { key: "Enter" });
    expect(display().textContent).toBe("Padded");
    expect(changes).toEqual([{ value: "Padded", previous: "Original" }]);

    display().click();
    expect(input().value).toBe("Padded");
    key(input(), { key: "Enter" });
    expect(display().textContent).toBe("Padded");
    expect(changes).toHaveLength(1);
  });

  // --- Teardown -------------------------------------------------------------------

  const controllerFor = (): EditableController => {
    const instance = application.getControllerForElementAndIdentifier(root(), "stimeo--editable");
    if (!(instance instanceof EditableController)) throw new Error("Expected editable controller");
    return instance;
  };

  it("stops committing on focus loss once disconnected", async () => {
    await mount();
    display().click();
    input().value = "Unsaved";
    controllerFor().disconnect();

    input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));

    expect(root().dataset.mode).toBe("editing");
    expect(display().textContent).toBe("Original");
  });

  it("starts a reconnect free of a composition the disconnect interrupted", async () => {
    await mount();
    display().click();
    input().dispatchEvent(new CompositionEvent("compositionstart"));
    const instance = controllerFor();
    // Moving the controller element without moveBefore takes focus from the field; in
    // Chromium the move ends the conversion with no compositionend. The controller disconnects
    // and connects again.
    instance.element.parentElement?.append(instance.element);
    instance.disconnect();
    instance.connect();

    display().click();
    key(input(), { key: "Escape" });

    expect(root().dataset.mode).toBe("display");
  });

  it("announces the editable trigger by its accessible name", async () => {
    await mount();
    const phrases = await captureSpeech({ container: root(), steps: 1 });
    expect(phrases).toEqual(["button, Edit title", "Original"]);
  });

  it("has no machine-detectable a11y violations (display and editing)", async () => {
    await mount();
    await expectNoA11yViolations(root());
    display().click();
    await expectNoA11yViolations(root());
  });
});
