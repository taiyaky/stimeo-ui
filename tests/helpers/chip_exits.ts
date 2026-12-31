import { Application } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DialogController } from "../../src/controllers/dialog_controller";
import { expectNothingLeftBy } from "./cut_in_connect";
import { byId } from "./dom";
import { press, typeKey } from "./keyboard";
import { recordListeners } from "./listeners";
import {
  askToOpen,
  at,
  chipField,
  chipOptions,
  chipState,
  INNER_DIALOG,
  OUTSIDE,
  onClosingIn,
  removeButton,
  rowsOf,
} from "./modal_places";
import { captureStateEvents } from "./state_events";
import { disconnectAndStopApplication } from "./stimulus";
import { tick } from "./timing";

/*
 * Where focus goes when the chip that holds it leaves a field whose input opens the list on
 * `focus`: to the input, and the list stays as it was. The field moved focus, so a closed list
 * stays closed, and the user opens it the usual ways from there.
 */

/** One way the chip that holds focus leaves the field. */
export interface ChipExit {
  /** The options selected at the start; the last one's chip is the one that goes. */
  selected: string[];
  /** Takes the chip away. */
  leave: () => unknown;
  /** Whether it is a key of the chip's button, so that button has to hold focus. */
  key?: true;
}

/** The ways every chip field has. */
const exitsOf = (identifier: string): Record<string, ChipExit> => {
  const last = () => rowsOf(identifier, "tag").at(-1);
  const onItsButton = (key: string): ChipExit => ({
    selected: ["a"],
    leave: () => press(removeButton(identifier, last()), key),
    key: true,
  });
  return {
    "a lower max": {
      selected: ["a", "b"],
      leave: () => byId("root").setAttribute(`data-stimeo--${identifier}-max-value`, "1"),
    },
    "its option, which a script toggles off": {
      selected: ["a", "b"],
      leave: () => byId("b").dispatchEvent(new CustomEvent("toggle-off")),
    },
    "another container of chips that takes over": {
      selected: ["a", "b"],
      leave: () =>
        byId("chips").insertAdjacentHTML("beforebegin", `<div ${at(identifier, "tags")}></div>`),
    },
    "its button, as the last chip": {
      selected: ["a"],
      leave: () => removeButton(identifier, last()).click(),
    },
    "Delete, as the last chip": onItsButton("Delete"),
    "Backspace, as the last chip": onItsButton("Backspace"),
  };
};

/**
 * Declares the cases of one chip field.
 *
 * @param identifier - The field, without its prefix.
 * @param register - Registers its controller.
 * @param own - The ways only this field has.
 */
export function describeChipExits(
  identifier: string,
  register: (application: Application) => void,
  own: Record<string, ChipExit> = {},
): void {
  describe(`${identifier}: focus inside a chip that leaves`, () => {
    let application: Application;

    const expanded = () => byId("query").getAttribute("aria-expanded");
    const isShown = () => [!byId("list").hidden, expanded()];
    const CLOSED = [false, "false"];
    const OPEN = [true, "true"];

    const mount = async (selected: string[], arrange = () => {}): Promise<void> => {
      const options = chipOptions(identifier, selected, ["other"]).replaceAll(
        '<li id="',
        `<li data-action="toggle-off->stimeo--${identifier}#toggleOption" id="`,
      );
      document.body.innerHTML = `${chipField(identifier, options, INNER_DIALOG)}${OUTSIDE}`;
      arrange();
      application = Application.start();
      application.register("stimeo--dialog", DialogController);
      register(application);
      await tick();
      expect(rowsOf(identifier, "tag")).toHaveLength(selected.length);
    };

    /** The ways focus is in a chip as it goes. */
    const HOLDS: Record<string, (chip: HTMLElement | undefined) => void> = {
      "its own button": (chip) => removeButton(identifier, chip).focus(),
      "a control in it": (chip) => chip?.querySelector<HTMLElement>("#opener")?.focus(),
      "a modal open in it": (chip) => askToOpen(chip?.querySelector("#opener") as HTMLElement),
      "a modal open in it, whose opener has gone": (chip) => {
        const opener = chip?.querySelector("#opener") as HTMLElement;
        askToOpen(opener);
        opener.remove();
      },
      "a modal whose listener takes focus to its button": (chip) =>
        onClosingIn(chip, () => removeButton(identifier, chip).focus()),
    };

    const EXITS = Object.entries({ ...exitsOf(identifier), ...own });
    const CASES = EXITS.flatMap(([exit, way]) =>
      Object.entries(HOLDS)
        .slice(0, way.key && 1)
        .map(([from, hold]) => ({ exit, from, hold, ...way })),
    );

    afterEach(() => {
      disconnectAndStopApplication(application);
      document.body.innerHTML = "";
      document.body.style.overflow = "";
    });

    it.each(CASES)("keeps a closed list closed: $exit, from $from", async (way) => {
      await mount(way.selected);
      way.hold(rowsOf(identifier, "tag").at(-1));
      expect(isShown()).toEqual(CLOSED);

      await way.leave();
      await tick();

      expect(document.activeElement).toBe(byId("query"));
      expect(isShown()).toEqual(CLOSED);
    });

    it.each(CASES)("keeps an open list open: $exit, from $from", async (way) => {
      await mount(way.selected);
      byId("query").focus();
      expect(isShown()).toEqual(OPEN);
      way.hold(rowsOf(identifier, "tag").at(-1));

      await way.leave();
      await tick();

      expect(document.activeElement).toBe(byId("query"));
      expect(isShown()).toEqual(OPEN);
    });

    it.each(EXITS)("goes to an input ahead of the chips all the same: %s", async (_, way) => {
      await mount(way.selected, () => byId("root").prepend(byId("query")));
      removeButton(identifier, rowsOf(identifier, "tag").at(-1)).focus();
      expect(isShown()).toEqual(CLOSED);

      await way.leave();
      await tick();

      expect(document.activeElement).toBe(byId("query"));
      expect(isShown()).toEqual(CLOSED);
    });

    it.each<[string, () => unknown]>([
      ["a character", () => byId("query").dispatchEvent(new InputEvent("input"))],
      ["ArrowDown", () => typeKey(byId("query"), "ArrowDown")],
      [
        "focus that comes back",
        () => {
          byId("query").blur();
          byId("query").focus();
        },
      ],
    ])("opens the list for what the user does next: %s", async (_, act) => {
      await mount(["a", "b"]);
      removeButton(identifier, rowsOf(identifier, "tag").at(-1)).focus();
      byId("root").setAttribute(`data-stimeo--${identifier}-max-value`, "1");
      await tick();
      expect(isShown()).toEqual(CLOSED);

      act();

      expect(isShown()).toEqual(OPEN);
    });

    it("leaves no listener on the input it moved focus to once it is turned off", async () => {
      const ledger = recordListeners();
      await mount(["a", "b"]);
      const before = ledger.live(byId("query"), "blur").length;
      removeButton(identifier, rowsOf(identifier, "tag").at(-1)).focus();
      byId("root").setAttribute(`data-stimeo--${identifier}-max-value`, "1");
      await tick();
      expect(ledger.live(byId("query"), "blur").length).toBeGreaterThan(before);

      application.unload(`stimeo--${identifier}`);

      expect(ledger.live(byId("query"))).toEqual([]);
    });

    /** Runs `act` once, in the focus move out of the chip; the spy says it ran. */
    const onRetreat = (act: () => unknown) => {
      const listener = vi.fn(() => void act());
      byId("query").addEventListener("focus", listener, { once: true });
      return listener;
    };
    const toggle = (id: string) =>
      document.getElementById(id)?.dispatchEvent(new CustomEvent("toggle-off"));
    const pressLast = () => typeKey(byId("query"), "Backspace");
    const pressFirst = () => removeButton(identifier, rowsOf(identifier, "tag")[0]).click();
    /** What a listener of the focus move can do to the selection. */
    const MOVES: Record<string, () => unknown> = {
      nothing: () => {},
      "Backspace in the input": pressLast,
      "the button of the first chip": pressFirst,
      "an option selected": () => toggle("other"),
      "an option selected and taken back": () => {
        toggle("other");
        toggle("other");
      },
      "the option of the chip toggled": () => toggle("b"),
    };
    const recordReports = () =>
      captureStateEvents(`stimeo--${identifier}`, ["change", "reconcile"], byId("root"));
    /** Expects the chips, the options and the fields to hold one selection, and returns it. */
    const expectOneSelection = (): unknown[] => {
      const { chips, selected, submitted } = chipState(identifier);
      expect([...selected].sort()).toEqual([...chips].sort());
      expect([...submitted].sort()).toEqual([...chips].sort());
      return [...chips].sort();
    };

    it.each(
      Object.entries({
        "a lower max": exitsOf(identifier)["a lower max"] as ChipExit,
        ...own,
      }).flatMap(([exit, way]) =>
        Object.entries(MOVES).map(([move, act]) => ({ exit, move, act, ...way })),
      ),
    )("reports each selection once: $exit, and $move in the focus move", async (way) => {
      await mount(way.selected);
      removeButton(identifier, rowsOf(identifier, "tag").at(-1)).focus();
      const listener = onRetreat(way.act);
      const reports = recordReports();

      way.leave();
      await tick();
      reports.stop();

      expect(listener).toHaveBeenCalledOnce();
      const moves = reports.seen.map(({ detail }) => [...(detail.values as string[])].sort());
      const states = [[...way.selected].sort(), ...moves];
      for (const [index, state] of moves.entries()) expect(state).not.toEqual(states[index]);
      expect(states.at(-1)).toEqual(expectOneSelection());
    });

    it("says nothing and leaves the chips when a listener of the focus move turns it off", async () => {
      await mount(["a", "b"]);
      removeButton(identifier, rowsOf(identifier, "tag").at(-1)).focus();
      const listener = onRetreat(() => application.unload(`stimeo--${identifier}`));
      const reports = recordReports();

      byId("root").setAttribute(`data-stimeo--${identifier}-max-value`, "1");
      await tick();
      reports.stop();

      expect(listener).toHaveBeenCalledOnce();
      expect(reports.seen).toEqual([]);
      expect(rowsOf(identifier, "tag")).toHaveLength(2);
    });

    it.each(
      ["a", "b"].flatMap((from) =>
        ["its own button", "a modal open in it"].flatMap((held) =>
          Object.entries(MOVES).map(([move, act]) => ({ from, held, move, act })),
        ),
      ),
    )(
      "connects with the selection $move leaves in the focus move out of $from, from $held",
      async (way) => {
        await mount(["a", "b"]);
        application.unload(`stimeo--${identifier}`);
        await tick();
        HOLDS[way.held]?.(
          rowsOf(identifier, "tag").find((chip) => chip.dataset.value === way.from),
        );
        const listener = onRetreat(way.act);
        const reports = recordReports();

        register(application);
        await tick();
        reports.stop();

        expect(listener).toHaveBeenCalledOnce();
        const values = expectOneSelection();
        const last = reports.seen.at(-1)?.detail.values as string[] | undefined;
        expect([...(last ?? ["a", "b"])].sort()).toEqual(values);
      },
    );

    it.each(
      ["its own button", "a modal open in it"].flatMap((held) => [
        { held, how: "turns it off", first: () => {} },
        {
          held,
          how: "takes its identifier away and turns it off",
          first: () => byId("root").removeAttribute("data-controller"),
        },
      ]),
    )(
      "holds nothing when a listener of the focus move $how as it connects, from $held",
      async ({ held, first }) => {
        await mount(["a", "b"]);
        byId("root").removeAttribute("data-controller");
        byId("root").setAttribute("data-later", `stimeo--${identifier}`);
        await tick();
        HOLDS[held]?.(rowsOf(identifier, "tag").at(-1));

        await expectNothingLeftBy(application, (cut) =>
          onRetreat(() => {
            first();
            cut();
          }),
        );

        expect(document.activeElement).toBe(byId("query"));
        expect(rowsOf(identifier, "tag")).toHaveLength(2);
      },
    );

    it("connects with one selection when a modal closes first and the options had moved", async () => {
      await mount(["a", "b"]);
      application.unload(`stimeo--${identifier}`);
      await tick();
      byId("other").setAttribute("aria-selected", "true");
      HOLDS["a modal open in it"]?.(rowsOf(identifier, "tag")[0]);
      const listener = onRetreat(pressLast);

      register(application);
      await tick();

      expect(listener).toHaveBeenCalledOnce();
      expect(expectOneSelection()).not.toContain("b");
    });

    it("opens the list when the user leaves the chips for the input", async () => {
      await mount(["a", "b"]);
      press(removeButton(identifier, rowsOf(identifier, "tag").at(-1)), "ArrowRight");
      expect(document.activeElement).toBe(byId("query"));
      expect(isShown()).toEqual(OPEN);
    });
  });
}
