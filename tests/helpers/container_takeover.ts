import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerStimeo } from "../../src/index";
import { isLeaving } from "../../src/utils/retreat_focus";
import { expectNothingLeftBy, withheld } from "./cut_in_connect";
import { byId } from "./dom";
import {
  askToOpen,
  expectModal,
  expectPageOperable,
  INNER_DIALOG,
  OUTSIDE,
  onClosingIn,
  recordDialog,
} from "./modal_places";
import { captureStateEvents } from "./state_events";
import { disconnectAndStopApplication } from "./stimulus";
import { tick } from "./timing";

/*
 * A component that shows the first of several containers turns the others `inert`. Another
 * container can come ahead of the first, and one that holds an open modal can come behind it.
 * Either way the modal closes before its container is out of use, and none opens there until
 * the container is first again.
 */

/** A component of that kind. */
export interface Containers {
  /** The markup, with `inside` in the one container. */
  html: (inside: string) => string;
  /** The attribute that makes an element one of the containers. */
  target: string;
  /** The id of the control focus goes to from a container that goes out of use. */
  focus: string;
}

/**
 * Declares the cases of one component.
 *
 * @param identifier - The component, without its prefix.
 * @param containers - Its markup.
 * @param register - Registers it, where `registerStimeo` does not.
 */
export function describeContainerTakeover(
  identifier: string,
  { html, target, focus }: Containers,
  register: (application: Application) => void = () => {},
): void {
  describe(`${identifier}: a modal inside a container that goes out of use`, () => {
    let application: Application;

    const mount = async (markup: string): Promise<void> => {
      document.body.innerHTML = `${markup}${OUTSIDE}`;
      application = Application.start();
      registerStimeo(application);
      register(application);
      await tick();
    };
    /** The container that holds the modal. */
    const container = (): HTMLElement => byId("modal").closest(`[${target}]`) as HTMLElement;
    const comeAhead = async (): Promise<void> => {
      container().insertAdjacentHTML("beforebegin", `<div id="ahead" ${target}></div>`);
      await tick();
    };
    /** Puts the modal in an element that is not a container yet, behind the one there is. */
    const setBesides = async (markup: string): Promise<void> => {
      await mount(markup);
      document.getElementById("place")?.removeAttribute("id");
      byId("root").insertAdjacentHTML("beforeend", `<div id="place">${INNER_DIALOG}</div>`);
      await tick();
    };
    const [name, value] = target.split("=") as [string, string];
    const comeBehind = (): void => byId("place").setAttribute(name, value.replaceAll('"', ""));

    afterEach(() => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = "";
      document.body.removeAttribute("style");
    });

    it("closes before another container comes ahead", async () => {
      await mount(html(INNER_DIALOG));
      askToOpen();
      expectModal();
      const reports = recordDialog();
      const earlier = container();

      await comeAhead();

      expect(earlier.hasAttribute("inert")).toBe(true);
      expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
      expect(byId("modal").hidden).toBe(true);
      expect(document.activeElement).toBe(byId(focus));
      expectPageOperable();
    });

    it("closes in an element that becomes a container behind the first", async () => {
      await setBesides(html(""));
      askToOpen();
      expectModal();
      const reports = recordDialog();

      comeBehind();
      await tick();

      expect(byId("place").hasAttribute("inert")).toBe(true);
      expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
      expect(document.activeElement).toBe(byId(focus));
      expectPageOperable();
    });

    /** Connects the component to a page where a modal is open in the container behind. */
    const connectWithModalBehind = async (act: () => unknown = () => {}) => {
      await setBesides(html("").replace('data-controller="', 'data-later="'));
      comeBehind();
      onClosingIn(byId("place"), act);
      expectModal();
      const reports = recordDialog();
      byId("root").setAttribute("data-controller", `stimeo--${identifier}`);
      await tick();
      return reports;
    };

    it("closes in the container behind as the component connects", async () => {
      const reports = await connectWithModalBehind();

      expect(byId("place").hasAttribute("inert")).toBe(true);
      expect(reports).toEqual([{ type: "close", reason: "container", shown: true }]);
      expectPageOperable();
    });

    it("leaves the container behind as it was when a listener turns the component off then", async () => {
      const reports = await connectWithModalBehind(() =>
        application.unload(`stimeo--${identifier}`),
      );

      expect(reports).toHaveLength(1);
      expect(byId("place").hasAttribute("inert")).toBe(false);
      expectPageOperable();
    });

    /** Turns the component off and returns what registers it again. */
    const turnOff = (): (() => void) => {
      const name = `stimeo--${identifier}`;
      const module = application.router.modules.find((loaded) => loaded.identifier === name);
      if (!module) throw new Error(`No ${name} is registered`);
      application.unload(name);
      return () => application.load(module.definition);
    };

    it.each<[string, () => Promise<void>]>([
      [
        "off as the one ahead leaves",
        async () => {
          const turnOn = turnOff();
          await tick();
          byId("ahead").remove();
          await tick();
          turnOn();
        },
      ],
      [
        "on again before the one ahead leaves",
        async () => {
          turnOff()();
          await tick();
          byId("ahead").remove();
        },
      ],
    ])("opens in the container that stays when the component is %s", async (_, change) => {
      await mount(html(INNER_DIALOG));
      const stays = container();
      await comeAhead();
      expect(stays.hasAttribute("inert")).toBe(true);

      await change();
      await tick();

      expect(stays.hasAttribute("inert")).toBe(false);
      expect(isLeaving(stays)).toBe(false);
      askToOpen();
      expectModal();
    });

    it.each<[string, () => void, string]>([
      ["comes ahead again", () => byId("ahead").before(byId("earlier")), "earlier"],
      ["is left alone", () => byId("ahead").remove(), "earlier"],
      ["stays behind", () => {}, "ahead"],
    ])(
      "covers only what is behind when the earlier container %s in the focus move",
      async (_, act, usable) => {
        await mount(html('<button type="button" id="held">Held</button>'));
        const earlier = byId("held").closest(`[${target}]`) as HTMLElement;
        earlier.id = "earlier";
        byId("held").focus();
        const listener = vi.fn(act);
        byId(focus).addEventListener("focus", listener, { once: true });

        earlier.insertAdjacentHTML("beforebegin", `<div id="ahead" ${target}></div>`);
        await tick();

        expect(listener).toHaveBeenCalledOnce();
        const inUse = [...document.querySelectorAll(`[${target}]:not([inert])`)];
        expect(inUse.map(({ id }) => id)).toEqual([usable]);
      },
    );

    it("keeps the container behind out of use when the component is turned on again", async () => {
      await mount(html(INNER_DIALOG));
      const behind = container();
      await comeAhead();

      turnOff()();
      await tick();

      expect(behind.hasAttribute("inert")).toBe(true);
      expect(isLeaving(behind)).toBe(true);
      askToOpen();
      expect(byId("modal").hidden).toBe(true);
    });

    describe.each<[how: string, first: () => void]>([
      ["turns the component off", () => {}],
      [
        "takes its identifier away and turns it off",
        () => byId("root").removeAttribute("data-controller"),
      ],
      ["takes it off the page and turns it off", () => byId("root").remove()],
    ])("a listener of the focus move out of the container behind %s", (_, first) => {
      /**
       * Runs `first`, then `cut`, once focus arrives where it goes from the container. The
       * function it returns expects focus to have gone there, and to be there while it can.
       */
      const onRescue = (cut: () => void) => {
        const listener = vi.fn(() => {
          first();
          cut();
        });
        const field = byId(focus);
        field.addEventListener("focus", listener, { once: true });
        return () => {
          expect(listener).toHaveBeenCalledOnce();
          expect(!field.isConnected || document.activeElement === field).toBe(true);
        };
      };

      it("leaves that container as it was, and says nothing", async () => {
        await mount(html('<button type="button" id="held">Held</button>'));
        const earlier = byId("held").closest(`[${target}]`) as HTMLElement;
        const reports = captureStateEvents(`stimeo--${identifier}`, ["change", "reconcile"]);
        byId("held").focus();
        const expectRescued = onRescue(() => application.unload(`stimeo--${identifier}`));

        earlier.insertAdjacentHTML("beforebegin", `<div id="ahead" ${target}></div>`);
        const ahead = byId("ahead");
        await tick();
        reports.stop();

        expectRescued();
        expect(earlier.hasAttribute("inert")).toBe(false);
        expect(ahead.childElementCount).toBe(0);
        expect(reports.seen).toEqual([]);
      });

      it("holds nothing when it does so as the component connects", async () => {
        await mount(withheld(html("")));
        byId("root").insertAdjacentHTML(
          "beforeend",
          `<div id="behind" ${target}><button type="button" id="held">Held</button></div>`,
        );
        const behind = byId("behind");
        byId("held").focus();

        let expectRescued = (): void => {};

        await expectNothingLeftBy(application, (cut) => {
          expectRescued = onRescue(cut);
        });

        expectRescued();
        expect(behind.hasAttribute("inert")).toBe(false);
      });
    });

    it("stays open in the first container as another comes behind", async () => {
      await mount(html(INNER_DIALOG));
      askToOpen();
      const reports = recordDialog();

      container().insertAdjacentHTML("afterend", `<div id="behind" ${target}></div>`);
      await tick();

      expect(byId("behind").hasAttribute("inert")).toBe(true);
      expect(reports).toEqual([]);
      expectModal();
    });

    it("opens again only once its container is first again", async () => {
      await mount(html(INNER_DIALOG));
      await comeAhead();
      const reports = recordDialog();

      askToOpen();
      expect(reports).toEqual([]);
      expect(byId("modal").hidden).toBe(true);
      expectPageOperable();

      byId("ahead").remove();
      await tick();
      askToOpen();
      expectModal();
    });

    it("leaves its container and focus where they are when a listener turns the component off", async () => {
      await mount(html(INNER_DIALOG));
      onClosingIn(container(), () => application.unload(`stimeo--${identifier}`));
      expectModal();

      await comeAhead();

      expect(byId("modal").hidden).toBe(true);
      expect(container().hasAttribute("inert")).toBe(false);
      expect(byId("ahead").childElementCount).toBe(0);
      expect(document.activeElement).toBe(byId("opener"));
      askToOpen();
      expectModal();
    });
  });
}
