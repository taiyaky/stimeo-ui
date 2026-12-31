import { Application, type Controller } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerStimeo } from "../src/index";
import { takeDeposit } from "../src/utils/focus_deposit";
import { byId } from "./helpers/dom";
import { separateCopy } from "./helpers/separate_copy";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/*
 * Focus and a Turbo frame that is loading. The content of the frame is stale and `inert` for
 * the length of the load, so a control in it can neither keep focus nor get it back from a
 * modal that closes. The way back waits instead: the end of the load follows it, unless the
 * user has moved on, the page was drawn anew, or the control is gone for good. A modal that
 * opens meanwhile takes it over as its own way back.
 */

let application: Application;

const at = (identifier: string, target: string): string =>
  `data-stimeo--${identifier}-target="${target}"`;

const CONTENT = `<div id="content" ${at("frame-loading", "content")}>
  <button type="button" id="opener">Open</button><input id="field" aria-label="Field">
</div>`;

const frame = (content = CONTENT, attributes = ""): string => `
  <turbo-frame id="frame" data-controller="stimeo--frame-loading" ${attributes}>${content}</turbo-frame>`;

const DIALOG = `
  <div id="modal-root" data-controller="stimeo--dialog">
    <div id="modal" role="dialog" aria-modal="true" aria-label="Details"
         ${at("dialog", "dialog")} hidden><button type="button" id="ok">OK</button></div>
  </div>`;

const OUTSIDE = '<button type="button" id="outside">Outside</button><p id="text">Text</p>';

const mount = async (html: string, start?: (app: Application) => void): Promise<void> => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  document.body.innerHTML = `${html}${OUTSIDE}`;
  application = Application.start();
  if (start) start(application);
  else registerStimeo(application);
  await tick();
};

const call = (id: string, identifier: string, method: string): unknown => {
  const found = application.getControllerForElementAndIdentifier(byId(id), `stimeo--${identifier}`);
  if (!found) throw new Error(`No ${identifier} on #${id}`);
  return (found as Controller & Record<string, () => unknown>)[method]?.();
};
const open = (): unknown => call("modal-root", "dialog", "open");
const close = (): unknown => call("modal-root", "dialog", "close");

const send = (type: string, id = "frame"): boolean =>
  byId(id).dispatchEvent(new Event(type, { bubbles: true }));
const load = (id?: string): boolean => send("turbo:before-fetch-request", id);
const loaded = (id?: string): boolean => send("turbo:frame-load", id);

/** What Turbo's frame renderer does: the frame stays and its children are the response's. */
const render = async (html: string, id = "frame"): Promise<void> => {
  byId(id).replaceChildren();
  byId(id).insertAdjacentHTML("beforeend", html);
  await tick();
};

/**
 * The control that has focus, or `nowhere`. The test DOM leaves focus on an element that is
 * hidden or turns `inert` while it holds it, where no user can be.
 */
const focused = (): string => {
  const active = document.activeElement;
  if (!active || active === document.body || active.closest("[hidden], [inert]")) return "nowhere";
  return active.id;
};

/** Draws the page anew the way Turbo announces it on the document element. */
const pageRender = (renderMethod: string, newBody?: HTMLElement): boolean =>
  document.documentElement.dispatchEvent(
    new CustomEvent("turbo:before-render", { bubbles: true, detail: { renderMethod, newBody } }),
  );

const press = (id: string): boolean =>
  byId(id).dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));

/** Opens the dialog from the control in the frame, and closes it while the frame loads. */
const closeDuringLoad = (): void => {
  byId("opener").focus();
  open();
  expect(focused()).toBe("ok");
  load();
  close();
  expect(focused()).toBe("nowhere");
};

afterEach(() => {
  disconnectAndStopApplication(application);
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a modal closed while the frame of its opener loads", () => {
  /** Every modal that returns focus, with how it closes. */
  const MODALS: Record<string, { html: string; open: () => unknown; close: () => unknown }> = {
    "alert-dialog": {
      html: `<div id="modal-root" data-controller="stimeo--alert-dialog">
        <div role="alertdialog" aria-modal="true" aria-label="Sure?"
             ${at("alert-dialog", "dialog")} hidden><button type="button">OK</button></div></div>`,
      open: () => call("modal-root", "alert-dialog", "open"),
      close: () => call("modal-root", "alert-dialog", "cancel"),
    },
    "command-palette": {
      html: `<div id="modal-root" data-controller="stimeo--command-palette">
        <div role="dialog" aria-modal="true" aria-label="Commands"
             ${at("command-palette", "dialog")} hidden>
          <input aria-label="Command" ${at("command-palette", "input")}></div></div>`,
      open: () => call("modal-root", "command-palette", "open"),
      close: () => call("modal-root", "command-palette", "close"),
    },
    dialog: { html: DIALOG, open, close },
    drawer: {
      html: `<div id="modal-root" data-controller="stimeo--drawer">
        <div role="dialog" aria-modal="true" aria-label="Cart"
             ${at("drawer", "panel")} hidden><button type="button">OK</button></div></div>`,
      open: () => call("modal-root", "drawer", "open"),
      close: () => call("modal-root", "drawer", "close"),
    },
    focus: {
      html: `<div id="modal-root" data-controller="stimeo--focus">
        <button type="button">Inside</button></div>`,
      open: () => call("modal-root", "focus", "activate"),
      close: () => {
        call("modal-root", "focus", "deactivate");
        // The scope stays on screen, so the page takes it away as it would a step it is done with.
        byId("modal-root").hidden = true;
      },
    },
    sidebar: {
      html: `<div id="modal-root" data-controller="stimeo--sidebar">
        <div ${at("sidebar", "panel")}><button type="button">OK</button></div></div>`,
      open: () => call("modal-root", "sidebar", "open"),
      close: () => call("modal-root", "sidebar", "close"),
    },
  };

  it.each(Object.entries(MODALS))(
    "gets focus back to the opener when the load ends: %s",
    async (_, modal) => {
      await mount(frame() + modal.html);
      byId("opener").focus();
      modal.open();
      expect(byId("modal-root").contains(document.activeElement)).toBe(true);
      load();
      modal.close();
      expect(focused()).not.toBe("opener");
      loaded();
      expect(focused()).toBe("opener");
    },
  );

  it("finds the opener the load replaced by its id, inside the frame alone", async () => {
    await mount(`<i id="opener-twin"></i>${frame()}${DIALOG}`);
    closeDuringLoad();
    const stale = byId("opener");
    await render(CONTENT);
    loaded();
    expect(focused()).toBe("opener");
    expect(document.activeElement).not.toBe(stale);
  });

  it.each([
    ["the response has no such control", '<div id="content"><button id="new">New</button></div>'],
    ["the control moved out of the frame", ""],
  ])("leaves focus where the browser put it when %s", async (_, response) => {
    await mount(frame() + DIALOG);
    closeDuringLoad();
    await render(response);
    if (!response) {
      const twin = document.createElement("button");
      twin.id = "opener";
      document.body.append(twin);
    }
    loaded();
    expect(focused()).toBe("nowhere");
  });

  it("gets focus back to the replaced opener when it closes after the load has ended", async () => {
    await mount(frame() + DIALOG);
    byId("opener").focus();
    open();
    load();
    await render(CONTENT);
    loaded();
    expect(focused()).toBe("ok");
    close();
    expect(focused()).toBe("opener");
  });

  it("gets focus back to an opener outside the content target too, once it is replaced", async () => {
    const plain = '<button type="button" id="opener">Open</button>';
    await mount(frame(plain) + DIALOG);
    closeDuringLoad();
    await render(plain);
    loaded();
    expect(focused()).toBe("opener");
  });

  it("does not move the page's scroll to the opener", async () => {
    await mount(frame() + DIALOG);
    closeDuringLoad();
    const focus = vi.spyOn(byId("opener"), "focus");
    loaded();
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  });

  it("falls back to its trigger outside the frame at once, and the load's end leaves it", async () => {
    const withTrigger = DIALOG.replace(
      '<div id="modal"',
      `<button type="button" id="trigger" ${at("dialog", "trigger")}>Open</button><div id="modal"`,
    );
    await mount(frame() + withTrigger);
    byId("opener").focus();
    open();
    load();
    close();
    expect(focused()).toBe("trigger");
    loaded();
    expect(focused()).toBe("trigger");
  });

  it("goes nowhere in a frame that is told not to restore focus", async () => {
    await mount(frame(CONTENT, 'data-stimeo--frame-loading-restore-focus-value="false"') + DIALOG);
    closeDuringLoad();
    loaded();
    expect(focused()).toBe("nowhere");
  });

  it("goes nowhere when the frame is told so during the load", async () => {
    await mount(frame() + DIALOG);
    closeDuringLoad();
    byId("frame").setAttribute("data-stimeo--frame-loading-restore-focus-value", "false");
    await tick();
    loaded();
    expect(focused()).toBe("nowhere");
  });

  it("works across copies of the library, each imported from its own entry", async () => {
    const loading = await separateCopy(() => import("../src/controllers/frame_loading_controller"));
    const dialog = await separateCopy(() => import("../src/controllers/dialog_controller"));
    await mount(frame() + DIALOG, (app) => {
      app.register("stimeo--frame-loading", loading.FrameLoadingController);
      app.register("stimeo--dialog", dialog.DialogController);
    });
    closeDuringLoad();
    loaded();
    expect(focused()).toBe("opener");
  });
});

describe("a user who moves on during the load", () => {
  /** The two ways focus comes to wait for a frame: a modal closed, or the load started on it. */
  const WAITS: [string, () => unknown, string][] = [
    ["a modal closed", closeDuringLoad, "opener"],
    [
      "the load took the field",
      () => {
        byId("field").focus();
        load();
        expect(focused()).toBe("nowhere");
      },
      "field",
    ],
  ];

  it.each(WAITS)("keeps focus where they went: %s", async (_, wait, expected) => {
    await mount(frame() + DIALOG);
    wait();
    byId("outside").focus();
    loaded();
    expect(focused()).toBe("outside");

    // Once they have moved, leaving that control brings nothing back.
    wait();
    byId("outside").focus();
    byId("outside").blur();
    loaded();
    expect(focused()).toBe("nowhere");

    // The same wait without a move is followed.
    wait();
    loaded();
    expect(focused()).toBe(expected);
  });

  it.each(WAITS)("keeps focus nowhere once they pressed the page: %s", async (_, wait) => {
    await mount(frame() + DIALOG);
    wait();
    press("text");
    loaded();
    expect(focused()).toBe("nowhere");
  });
});

describe("a modal opened while focus waits for a frame", () => {
  it.each([
    ["after", () => {}],
    ["before", loaded],
  ])("takes the way back over and closes %s the load has ended", async (when, early) => {
    await mount(`${frame()}${DIALOG}<div id="scope" data-controller="stimeo--focus">
      <button type="button" id="inside">Inside</button></div>`);
    closeDuringLoad();
    call("scope", "focus", "activate");
    expect(focused()).toBe("inside");
    if (when === "after") {
      loaded();
      expect(focused()).toBe("inside");
      call("scope", "focus", "deactivate");
    } else {
      call("scope", "focus", "deactivate");
      byId("scope").hidden = true;
      early();
    }
    expect(focused()).toBe("opener");
  });
});

describe("frames in one another", () => {
  const NESTED = frame(
    `<div id="content" ${at("frame-loading", "content")}>
      <turbo-frame id="inner" data-controller="stimeo--frame-loading">
        <div id="inner-content" ${at("frame-loading", "content")}>
          <button type="button" id="opener">Open</button></div>
      </turbo-frame></div>`,
  );

  it("waits for the last of them that is loading", async () => {
    await mount(NESTED + DIALOG);
    byId("opener").focus();
    open();
    load("inner");
    load("frame");
    close();
    loaded("frame");
    expect(focused()).toBe("nowhere");
    loaded("inner");
    expect(focused()).toBe("opener");
  });

  it("looks in the outer frame for the control once the inner one was replaced with it", async () => {
    await mount(NESTED + DIALOG);
    byId("opener").focus();
    load("frame");
    await render('<button type="button" id="opener">Open</button>');
    loaded("frame");
    expect(focused()).toBe("opener");
  });

  it("keeps waiting when a frame that has nothing to do with it ends", async () => {
    await mount(`${frame()}<turbo-frame id="other" data-controller="stimeo--frame-loading"></turbo-frame>
      ${DIALOG}`);
    load("other");
    closeDuringLoad();
    loaded("other");
    expect(focused()).toBe("nowhere");
    loaded();
    expect(focused()).toBe("opener");
  });
});

describe("a page that changes during the load", () => {
  it.each([
    ["replace", "nowhere"],
    ["morph", "opener"],
  ])("after a %s render focus ends on %s", async (method, expected) => {
    await mount(frame() + DIALOG);
    closeDuringLoad();
    pageRender(method);
    loaded();
    expect(focused()).toBe(expected);
  });

  it.each<[string, () => unknown]>([
    [
      "that held focus",
      () => {
        byId("opener").focus();
        load();
      },
    ],
    ["a dialog closed over", closeDuringLoad],
  ])("goes on with a permanent frame %s, which takes focus back there", async (_, start) => {
    await mount(frame(CONTENT, "data-turbo-permanent") + DIALOG);
    start();
    const newBody = document.createElement("body");
    newBody.innerHTML = `<turbo-frame id="frame" data-turbo-permanent></turbo-frame>${OUTSIDE}`;
    pageRender("replace", newBody);
    const carried = byId("frame");
    newBody.querySelector("#frame")?.replaceWith(carried);
    document.body.replaceWith(newBody);
    load();
    await tick();
    expect(focused()).toBe("nowhere");

    await render(CONTENT);
    loaded();

    expect(focused()).toBe("opener");
  });

  it("forgets the way back when the frame loses its controller", async () => {
    await mount(`${frame()}<turbo-frame id="other" data-controller="stimeo--frame-loading"></turbo-frame>
      ${DIALOG}`);
    load("other");
    closeDuringLoad();
    byId("frame").removeAttribute("data-controller");
    await tick();
    loaded("other");
    expect(focused()).toBe("nowhere");
  });
});

describe("a frame that leaves its controller's care while it loads", () => {
  it("drops the way back, and holds focus back from its content no longer", async () => {
    await mount(frame() + DIALOG);
    byId("opener").focus();
    open();
    load();
    close();
    byId("frame").removeAttribute("data-controller");
    await tick();
    expect(focused()).toBe("nowhere");

    byId("opener").focus();
    open();
    close();
    expect(focused()).toBe("opener");
  });
});

describe("a way back that has a better place to start", () => {
  it("starts at the element the user is on, ahead of the one that waits", async () => {
    await mount(frame() + DIALOG);
    closeDuringLoad();
    // Focus that a listener of the page stopped from being reported.
    window.addEventListener("focusin", (event) => event.stopImmediatePropagation(), {
      capture: true,
      once: true,
    });
    byId("outside").focus();
    open();
    loaded();
    close();
    expect(focused()).toBe("outside");
  });

  it("does not wait while the modal beneath has taken focus", async () => {
    const lower = DIALOG.replaceAll('"modal', '"lower').replace("</button>", `</button>${frame()}`);
    await mount(lower.replace('id="ok"', 'id="lower-ok"') + DIALOG);
    call("lower-root", "dialog", "open");
    byId("opener").focus();
    open();
    load();
    close();
    expect(focused()).toBe("lower-ok");
    expect(takeDeposit()).toEqual([]);
  });
});
