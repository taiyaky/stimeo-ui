import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlertDialogController } from "../src/controllers/alert_dialog_controller";
import { CommandPaletteController } from "../src/controllers/command_palette_controller";
import { ConfirmController } from "../src/controllers/confirm_controller";
import { DialogController } from "../src/controllers/dialog_controller";
import { DrawerController } from "../src/controllers/drawer_controller";
import { SidebarController } from "../src/controllers/sidebar_controller";
import { byId } from "./helpers/dom";
import { host } from "./helpers/former_first";
import { captureStateEvents } from "./helpers/state_events";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { type Actions, describeTargetGap, type TargetGapCase } from "./helpers/target_gap";
import { flushMicrotasks, tick } from "./helpers/timing";

/** A viewport on the narrow side of every breakpoint. */
const narrow = () =>
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

const OUTSIDE = `<button id="outside">Outside</button>`;

const sidebar = (panel: string, trigger: string, backdrop: string) =>
  OUTSIDE +
  host(
    "sidebar",
    `<button id="${trigger}" data-stimeo--sidebar-target="trigger" aria-controls="${panel}">Menu</button>
     <div id="${backdrop}" data-stimeo--sidebar-target="backdrop" hidden></div>
     <aside id="${panel}" data-stimeo--sidebar-target="panel" aria-label="Main"><a id="first" href="#a">A</a></aside>`,
  );

const drawer = (panel: string, overlay: string) =>
  OUTSIDE +
  host(
    "drawer",
    `<button id="trigger" data-stimeo--drawer-target="trigger">Open</button>
     <div id="${overlay}" data-stimeo--drawer-target="overlay" hidden></div>
     <div id="${panel}" data-stimeo--drawer-target="panel" role="dialog" aria-modal="true" aria-label="D"
          data-state="closed" hidden><button id="first">Close</button></div>`,
  );

const palette = (dialog: string, input: string) =>
  OUTSIDE +
  host(
    "command-palette",
    `<div id="${dialog}" data-stimeo--command-palette-target="dialog" role="dialog" aria-modal="true" aria-label="P" hidden>
       <button id="before">Help</button>
       <input id="${input}" data-stimeo--command-palette-target="input" role="combobox" aria-label="Command" aria-controls="palette-list">
       <ul id="palette-list" data-stimeo--command-palette-target="list" role="listbox" aria-label="Commands">
         <li id="o1" data-stimeo--command-palette-target="option" role="option">One</li>
       </ul>
       <p id="empty" data-stimeo--command-palette-target="empty" hidden>No commands</p>
     </div>`,
  );

const DIALOG =
  OUTSIDE +
  host(
    "dialog",
    `<button id="trigger" data-stimeo--dialog-target="trigger">Open</button>
     <div id="held" data-stimeo--dialog-target="dialog" role="dialog" aria-modal="true" aria-label="D"><button id="first">Close</button></div>`,
  );

const CONFIRM = `${OUTSIDE}<button id="ask" data-turbo-confirm="Delete this item?">Delete</button>${host(
  "confirm",
  `<div id="held" data-stimeo--confirm-target="dialog" role="alertdialog" aria-modal="true" aria-label="C">
     <p id="message" data-stimeo--confirm-target="message"></p>
     <button id="ok" data-stimeo--confirm-target="confirm"></button>
     <button id="cancel" data-stimeo--confirm-target="cancel"></button>
   </div>`,
)}`;

/** Asks the confirm bridge for a decision, as a click on the page's own button does. */
const ask = (controller: Actions) => {
  const event = new Event("click", { cancelable: true });
  Object.defineProperty(event, "currentTarget", { value: document.getElementById("ask") });
  controller.request?.(event);
};

const open = (controller: Actions) => void controller.open?.();
const close = (controller: Actions) => void controller.close?.();

/** The modals' targets, run through {@link describeTargetGap}. */
const cases: readonly (readonly [string, TargetGapCase])[] = [
  [
    "sidebar: panel, over the page",
    {
      identifier: "stimeo--sidebar",
      controller: SidebarController,
      markup: sidebar("held", "trigger", "backdrop"),
      target: "panel",
      setup: narrow,
      open,
      close,
      attributes: ["data-mode", "data-state", "hidden"],
    },
  ],
  [
    "sidebar: panel, in the page",
    {
      identifier: "stimeo--sidebar",
      controller: SidebarController,
      markup: sidebar("held", "trigger", "backdrop"),
      target: "panel",
      open,
      close,
      attributes: ["data-mode", "data-state", "hidden"],
    },
  ],
  [
    "sidebar: backdrop",
    {
      identifier: "stimeo--sidebar",
      controller: SidebarController,
      markup: sidebar("panel", "trigger", "held"),
      target: "backdrop",
      setup: narrow,
      open,
      close,
      attributes: ["data-state", "hidden"],
    },
  ],
  [
    "sidebar: trigger",
    {
      identifier: "stimeo--sidebar",
      controller: SidebarController,
      markup: sidebar("panel", "held", "backdrop"),
      target: "trigger",
      setup: narrow,
      open,
      close,
      attributes: ["aria-expanded"],
      former: "same",
    },
  ],
  [
    "drawer: panel",
    {
      identifier: "stimeo--drawer",
      controller: DrawerController,
      markup: drawer("held", "overlay"),
      target: "panel",
      open,
      close,
      attributes: ["data-placement", "data-state", "hidden"],
    },
  ],
  [
    "drawer: overlay",
    {
      identifier: "stimeo--drawer",
      controller: DrawerController,
      markup: drawer("panel", "held"),
      target: "overlay",
      open,
      close,
      attributes: ["data-state", "hidden"],
    },
  ],
  [
    "dialog: dialog",
    {
      identifier: "stimeo--dialog",
      controller: DialogController,
      markup: DIALOG,
      target: "dialog",
      open,
      close,
      attributes: ["hidden"],
    },
  ],
  [
    "alert-dialog: dialog",
    {
      identifier: "stimeo--alert-dialog",
      controller: AlertDialogController,
      markup:
        OUTSIDE +
        host(
          "alert-dialog",
          `<button id="trigger" data-stimeo--alert-dialog-target="trigger">Delete</button>
           <div id="held" data-stimeo--alert-dialog-target="dialog" role="alertdialog" aria-modal="true" aria-label="A">
             <button id="first">Delete</button>
             <button id="least" data-stimeo--alert-dialog-target="initialFocus">Cancel</button>
           </div>`,
        ),
      target: "dialog",
      open,
      close: (controller) => void controller.cancel?.(),
      attributes: ["hidden"],
    },
  ],
  [
    "confirm: dialog",
    {
      identifier: "stimeo--confirm",
      controller: ConfirmController,
      markup: CONFIRM,
      target: "dialog",
      setup: () => vi.stubGlobal("confirm", () => false),
      open: ask,
      close: (controller) => void controller.cancel?.(),
      attributes: ["hidden"],
    },
  ],
  [
    "command-palette: dialog",
    {
      identifier: "stimeo--command-palette",
      controller: CommandPaletteController,
      markup: palette("held", "input"),
      target: "dialog",
      open,
      close,
      attributes: ["hidden"],
    },
  ],
  [
    "command-palette: input",
    {
      identifier: "stimeo--command-palette",
      controller: CommandPaletteController,
      markup: palette("dialog", "held"),
      target: "input",
      open,
      close,
      attributes: ["aria-expanded", "aria-activedescendant"],
    },
  ],
];

describeTargetGap(cases);

/** What a component reads from a target, not what it writes on one, while its token is away. */
describe("a modal that reads a target whose token is away", () => {
  let application: Application;

  const start = async (
    id: string,
    controller: ControllerConstructor,
    markup: string,
  ): Promise<Actions> => {
    document.body.innerHTML = markup;
    application = Application.start();
    application.register(`stimeo--${id}`, controller);
    await tick();
    return application.getControllerForElementAndIdentifier(
      document.querySelector(`[data-controller~="stimeo--${id}"]`) as HTMLElement,
      `stimeo--${id}`,
    ) as unknown as Actions;
  };
  /** Takes the target token off the element with `target` for the length of `act`. */
  const without = (id: string, target: string, act: () => void) => {
    const element = byId(target);
    const name = `data-stimeo--${id}-target`;
    const tokens = element.getAttribute(name) as string;
    element.removeAttribute(name);
    act();
    element.setAttribute(name, tokens);
  };
  /** An event as the element with `id` receives it. */
  const pressed = (id: string) => ({ target: byId(id), currentTarget: byId(id) });

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
    document.body.removeAttribute("style");
    vi.unstubAllGlobals();
  });

  it("dialog: closes on a press of its backdrop", async () => {
    const controller = await start("dialog", DialogController, DIALOG);
    controller.open?.();
    without("dialog", "held", () => controller.closeOnBackdrop?.(pressed("held")));

    expect(byId("held").hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
  });

  it("dialog: closes on a press of a backdrop that took the place of the current one", async () => {
    const controller = await start("dialog", DialogController, DIALOG);
    controller.open?.();
    const next = byId("held").cloneNode(true) as HTMLElement;
    byId("held").replaceWith(next);
    controller.closeOnBackdrop?.(pressed("held"));

    expect(next.hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
  });

  it("drawer: closes on a press of its overlay", async () => {
    const controller = await start("drawer", DrawerController, drawer("panel", "held"));
    controller.open?.();
    without("drawer", "held", () => controller.closeOnBackdrop?.(pressed("held")));

    expect(byId("panel").hidden).toBe(true);
    expect(byId("held").hidden).toBe(true);
  });

  it("drawer: closes on a press of an overlay that took the place of the current one", async () => {
    const controller = await start("drawer", DrawerController, drawer("panel", "held"));
    controller.open?.();
    const next = byId("held").cloneNode(true) as HTMLElement;
    byId("held").replaceWith(next);
    controller.closeOnBackdrop?.(pressed("held"));

    expect(byId("panel").hidden).toBe(true);
    expect(next.hidden).toBe(true);
  });

  it("drawer: opens nothing once its panel and overlay have left the page", async () => {
    const controller = await start("drawer", DrawerController, drawer("panel", "overlay"));
    const panel = byId("panel");
    const events = captureStateEvents("stimeo--drawer");
    panel.remove();
    byId("overlay").remove();
    controller.open?.();
    events.stop();

    expect(events.names()).toEqual([]);
    expect(document.body.style.overflow).toBe("");
    expect(panel.hidden).toBe(true);
  });

  it("drawer: opens over an overlay that took the place of the current one", async () => {
    const controller = await start("drawer", DrawerController, drawer("panel", "overlay"));
    const next = byId("overlay").cloneNode(true) as HTMLElement;
    byId("panel").remove();
    byId("overlay").replaceWith(next);
    controller.open?.();

    expect(next.hidden).toBe(false);
    expect(next.dataset.state).toBe("open");
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("drawer: reports the opening of a panel that took the place of the current one", async () => {
    const controller = await start("drawer", DrawerController, drawer("panel", "overlay"));
    const former = byId("panel");
    const next = former.cloneNode(true) as HTMLElement;
    const states: (string | undefined)[][] = [];
    document.addEventListener(
      "stimeo--drawer:open",
      () => states.push([former.dataset.state, next.dataset.state]),
      { once: true },
    );
    former.before(next);
    controller.open?.();

    expect(states).toEqual([["closed", "open"]]);
    expect([former.hidden, next.hidden]).toEqual([true, false]);
  });

  it("drawer: stays open on the panel a focus listener renders while the drawer moves", async () => {
    const controller = await start("drawer", DrawerController, drawer("panel", "overlay"));
    controller.open?.();
    const next = byId("panel").cloneNode(true) as HTMLElement;
    const rendered = byId("panel").cloneNode(true) as HTMLElement;
    byId("panel").replaceWith(next);
    // The trap moves focus into the panel that took the place of the current one.
    next.addEventListener("focusin", () => next.replaceWith(rendered), { once: true });
    rendered.hidden = true;
    controller.open?.();

    expect(next.isConnected).toBe(false);
    expect([rendered.dataset.state, rendered.hidden]).toEqual(["open", false]);
    expect(rendered.contains(document.activeElement)).toBe(true);
  });

  it("drawer: opens the panel a focus listener renders while the drawer starts over", async () => {
    const controller = await start("drawer", DrawerController, drawer("panel", "overlay"));
    byId("overlay").remove();
    await tick();
    byId("trigger").focus();
    controller.open?.();
    const next = byId("panel").cloneNode(true) as HTMLElement;
    next.id = "next";
    const rendered = next.cloneNode(true) as HTMLElement;
    byId("panel").replaceWith(next);
    await flushMicrotasks();
    // The panel of another item closes the drawer, which hands focus back to the trigger.
    byId("trigger").addEventListener("focus", () => next.replaceWith(rendered), { once: true });
    controller.open?.();
    await tick();

    expect(next.isConnected).toBe(false);
    expect([rendered.dataset.state, rendered.hidden]).toEqual(["open", false]);
    expect(rendered.contains(document.activeElement)).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("drawer: writes the state on an overlay the server renders anew", async () => {
    const controller = await start("drawer", DrawerController, drawer("panel", "overlay"));
    controller.open?.();
    const next = document.createElement("div");
    next.setAttribute("data-stimeo--drawer-target", "overlay");
    byId("overlay").replaceWith(next);
    await tick();

    expect(next.dataset.state).toBe("open");
    expect(next.hidden).toBe(false);
  });

  it("drawer: hides at once when its panel has left the page as it closes", async () => {
    const controller = await start("drawer", DrawerController, drawer("panel", "overlay"));
    controller.open?.();
    const panel = byId("panel");
    vi.stubGlobal("getComputedStyle", () => ({
      transitionProperty: "transform",
      transitionDuration: "200ms",
      transitionDelay: "0s",
    }));
    panel.remove();
    controller.close?.();

    expect(panel.hidden).toBe(true);
    expect(byId("overlay").hidden).toBe(true);
    expect(byId("overlay").hasAttribute("inert")).toBe(false);
  });

  it("command-palette: closes on a press of its backdrop", async () => {
    const controller = await start(
      "command-palette",
      CommandPaletteController,
      palette("held", "input"),
    );
    controller.open?.();
    without("command-palette", "held", () => controller.closeOnBackdrop?.(pressed("held")));

    expect(byId("held").hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
  });

  it("command-palette: closes on a press of a backdrop that took the place of the current one", async () => {
    const controller = await start(
      "command-palette",
      CommandPaletteController,
      palette("held", "input"),
    );
    controller.open?.();
    const next = byId("held").cloneNode(true) as HTMLElement;
    byId("held").replaceWith(next);
    controller.closeOnBackdrop?.(pressed("held"));

    expect(next.hidden).toBe(true);
    expect(document.body.style.overflow).toBe("");
  });

  it("command-palette: filters by the input and shows the empty region", async () => {
    const controller = await start(
      "command-palette",
      CommandPaletteController,
      palette("dialog", "held"),
    );
    controller.open?.();
    (byId("held") as HTMLInputElement).value = "nothing";
    without("command-palette", "held", () =>
      without("command-palette", "empty", () => controller.filter?.()),
    );

    expect(byId("o1").hidden).toBe(true);
    expect(byId("empty").hidden).toBe(false);
    expect(byId("held").hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("command-palette: filters by an input that has just taken the place of another", async () => {
    const controller = await start(
      "command-palette",
      CommandPaletteController,
      palette("dialog", "held"),
    );
    controller.open?.();
    const next = byId("held").cloneNode(true) as HTMLInputElement;
    next.value = "nothing";
    byId("held").replaceWith(next);
    controller.filter?.();

    expect(byId("o1").hidden).toBe(true);
  });

  it("command-palette: hides an empty region that another one precedes", async () => {
    const controller = await start(
      "command-palette",
      CommandPaletteController,
      palette("dialog", "input"),
    );
    controller.open?.();
    (byId("input") as HTMLInputElement).value = "nothing";
    controller.filter?.();
    const former = byId("empty");
    const next = former.cloneNode(true) as HTMLElement;
    next.id = "next-empty";
    former.before(next);
    await tick();

    expect(former.hidden).toBe(true);
    expect(next.hidden).toBe(false);
  });

  it("command-palette: empties the query of the input as it opens again", async () => {
    const controller = await start(
      "command-palette",
      CommandPaletteController,
      palette("dialog", "held"),
    );
    (byId("held") as HTMLInputElement).value = "nothing";
    without("command-palette", "held", () => controller.open?.());

    expect((byId("held") as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(byId("held"));
    expect(byId("held").getAttribute("aria-activedescendant")).toBe("o1");
  });

  it("sidebar: opens over a backdrop that took the place of the current one", async () => {
    narrow();
    const controller = await start(
      "sidebar",
      SidebarController,
      sidebar("panel", "trigger", "backdrop"),
    );
    const next = byId("backdrop").cloneNode(true) as HTMLElement;
    byId("backdrop").replaceWith(next);
    controller.open?.();

    expect(next.hidden).toBe(false);
    expect(next.dataset.state).toBe("open");
  });

  it("sidebar: writes the state on a backdrop the server renders anew", async () => {
    narrow();
    const controller = await start(
      "sidebar",
      SidebarController,
      sidebar("panel", "trigger", "backdrop"),
    );
    controller.open?.();
    const next = document.createElement("div");
    next.setAttribute("data-stimeo--sidebar-target", "backdrop");
    byId("backdrop").replaceWith(next);
    await tick();

    expect(next.dataset.state).toBe("open");
    expect(next.hidden).toBe(false);
  });

  it("sidebar: reports a press of its backdrop as outside", async () => {
    narrow();
    const controller = await start(
      "sidebar",
      SidebarController,
      sidebar("panel", "trigger", "held"),
    );
    controller.open?.();
    const events = captureStateEvents("stimeo--sidebar");
    without("sidebar", "held", () => controller.close?.(pressed("held")));
    events.stop();

    expect(events.reasons()).toEqual(["outside"]);
  });

  it("sidebar: returns focus to its trigger when nothing was focused before it opened", async () => {
    narrow();
    const controller = await start(
      "sidebar",
      SidebarController,
      sidebar("panel", "held", "backdrop"),
    );
    controller.open?.();
    expect(document.activeElement).toBe(byId("first"));
    without("sidebar", "held", () => controller.close?.());

    expect(document.activeElement).toBe(byId("held"));
  });

  it.each([
    ["message", "Delete this item?"],
    ["ok", "OK"],
    ["cancel", "Cancel"],
  ])("confirm: words the prompt in its %s", async (slot, text) => {
    const controller = await start("confirm", ConfirmController, CONFIRM);
    without("confirm", slot, () => ask(controller));

    expect(byId(slot).textContent).toBe(text);
    expect(document.activeElement).toBe(byId("cancel"));
  });

  it("confirm: leaves a slot outside the dialog as the page wrote it", async () => {
    const controller = await start("confirm", ConfirmController, CONFIRM);
    const message = byId("message");
    message.textContent = "Outside";
    byId("held").before(message);
    ask(controller);

    expect(message.textContent).toBe("Outside");
    expect(byId("held").hidden).toBe(false);
  });

  it.each([
    ["message", ""],
    ["ok", ""],
    ["cancel", ""],
  ])("confirm: leaves a %s that is no longer a slot as it was", async (slot, text) => {
    const controller = await start("confirm", ConfirmController, CONFIRM);
    byId(slot).removeAttribute("data-stimeo--confirm-target");
    await tick();
    ask(controller);

    expect(byId(slot).textContent).toBe(text);
    expect(byId("held").hidden).toBe(false);
  });

  it("confirm: asks in a dialog that took the place of the current one", async () => {
    const native = vi.fn(() => true);
    vi.stubGlobal("confirm", native);
    const controller = await start("confirm", ConfirmController, CONFIRM);
    const next = byId("held").cloneNode(true) as HTMLElement;
    byId("held").replaceWith(next);
    ask(controller);

    expect(native).not.toHaveBeenCalled();
    expect(next.hidden).toBe(false);
    expect(byId("message").textContent).toBe("Delete this item?");
  });

  it("confirm: reports the answer with the dialog that took the place of the current one hidden", async () => {
    const controller = await start("confirm", ConfirmController, CONFIRM);
    ask(controller);
    const next = byId("held").cloneNode(true) as HTMLElement;
    const hidden: unknown[] = [];
    document.addEventListener("stimeo--confirm:resolve", () => hidden.push(next.hidden), {
      once: true,
    });
    byId("held").replaceWith(next);
    controller.cancel?.();

    expect(hidden).toEqual([true]);
  });

  it("confirm: asks the browser once its dialog has left the page", async () => {
    const native = vi.fn(() => true);
    vi.stubGlobal("confirm", native);
    const controller = await start("confirm", ConfirmController, CONFIRM);
    byId("held").remove();
    ask(controller);

    expect(native).toHaveBeenCalledWith("Delete this item?");
    expect(document.body.style.overflow).toBe("");
  });

  it("confirm: keeps asking in the page while only the target token is away", async () => {
    const native = vi.fn(() => true);
    vi.stubGlobal("confirm", native);
    const controller = await start("confirm", ConfirmController, CONFIRM);
    without("confirm", "held", () => ask(controller));

    expect(native).not.toHaveBeenCalled();
    expect(byId("held").hidden).toBe(false);
  });
});
