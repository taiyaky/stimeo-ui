import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, describe, expect, it } from "vitest";
import { AccordionController } from "../src/controllers/accordion_controller";
import { CountdownController } from "../src/controllers/countdown_controller";
import { IdleController } from "../src/controllers/idle_controller";
import { PopoverController } from "../src/controllers/popover_controller";
import { SeparatorController } from "../src/controllers/separator_controller";
import { SpinnerController } from "../src/controllers/spinner_controller";
import { byId, query } from "./helpers/dom";
import { keyEvent, press, typeKey } from "./helpers/keyboard";
import { defineStateAcrossMorphs } from "./helpers/state_across_morphs";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { delay, tick } from "./helpers/timing";
import { morphElement } from "./helpers/turbo_morph";

/** The attributes `names` of the element with `id`. */
const read = (id: string, ...names: string[]) => names.map((name) => byId(id).getAttribute(name));

const spinner = (state = "", { region = "", indicator = "hidden" } = {}) => `
  <div id="host" HOST ${state} data-action="start->stimeo--spinner#start stop->stimeo--spinner#stop">
    <p id="busy" ${region} data-stimeo--spinner-target="region">Results</p>
    <p id="mark" ${indicator} data-stimeo--spinner-target="indicator">Loading</p>
  </div>`;

const idle = ({ prompt = "hidden", phase = "" } = {}) => `
  <div id="host" HOST ${phase} data-action="answer->stimeo--idle#resume"
       data-stimeo--idle-timeout-value="60000" data-stimeo--idle-prompt-before-value="59980">
    <p id="prompt" ${prompt} data-stimeo--idle-target="prompt">Still there?</p>
    <p id="idle" hidden data-stimeo--idle-target="idle">Signed out</p>
  </div>`;

const popover = (hidden = "hidden", expanded = "false") => `
  <div id="host" HOST>
    <button id="trigger" type="button" aria-expanded="${expanded}" aria-controls="panel"
            data-stimeo--popover-target="trigger" data-action="stimeo--popover#toggle">Edit</button>
    <div id="panel" role="dialog" aria-label="Edit" ${hidden} data-stimeo--popover-target="panel">
      <p>Nothing to change.</p>
    </div>
  </div>`;

/** Presses Escape where focus is. */
const pressEscape = () => typeKey(document.activeElement ?? document, keyEvent("Escape"));

const separator = (range: string, focusable = true) => `
  <div id="host" HOST aria-label="Size" ${range}
       data-stimeo--separator-orientation-value="vertical"
       data-stimeo--separator-focusable-value="${focusable}"
       data-action="keydown->stimeo--separator#onKeydown"></div>`;

const separates = {
  identifier: "stimeo--separator",
  controller: SeparatorController,
  act: () => {
    press(byId("host"), "ArrowRight");
  },
  shows: () => read("host", "role", "tabindex", "aria-valuemin", "aria-valuemax", "aria-valuenow"),
  acted: ["separator", "0", "10", "90", "51"],
  followed: ["separator", "0", "10", "90", "70"],
  reports: ["reconcile"],
  goesOn: () => {
    press(byId("host"), "ArrowRight");
    expect(read("host", "aria-valuenow")).toEqual(["52"]);
  },
};
const declared = (value: number) =>
  `data-stimeo--separator-min-value="10" data-stimeo--separator-max-value="90"
   data-stimeo--separator-value-value="${value}"`;
const authored = (value: number) =>
  `aria-valuemin="10" aria-valuemax="90" aria-valuenow="${value}"`;

const countdown = (state: string, { reading = "00", deadline = "2126-06-06T00:01:00Z" } = {}) => `
  <div id="host" HOST role="timer" aria-live="off" data-state="${state}"
       data-stimeo--countdown-deadline-value="${deadline}"
       data-action="pause->stimeo--countdown#pause resume->stimeo--countdown#resume">
    <span id="minutes" data-stimeo--countdown-target="minutes">${reading}</span>
  </div>`;

const accordion = ({ expanded = "false", hidden = "hidden", labels = ["hidden", ""] } = {}) => `
  <div id="host" HOST>
    <h3><button id="trigger" type="button" aria-expanded="${expanded}" aria-controls="panel"
                data-stimeo--accordion-target="trigger" data-action="stimeo--accordion#toggle">
      <span id="less" data-stimeo--accordion-target="expandedLabel" ${labels[0]}>Hide</span>
      <span id="more" data-stimeo--accordion-target="collapsedLabel" ${labels[1]}>Show</span>
    </button></h3>
    <div id="panel" role="region" aria-labelledby="trigger" ${hidden}
         data-stimeo--accordion-target="panel">Details</div>
  </div>`;

defineStateAcrossMorphs([
  {
    name: "spinner",
    identifier: "stimeo--spinner",
    controller: SpinnerController,
    page: spinner(),
    changed: spinner('data-state="idle"'),
    derived: spinner("", { region: 'aria-busy="false"', indicator: 'hidden="until-found"' }),
    act: () => {
      byId("host").dispatchEvent(new Event("start"));
    },
    shows: () => [
      ...read("host", "data-state"),
      ...read("busy", "aria-busy"),
      ...read("mark", "hidden"),
    ],
    acted: ["loading", "true", null],
    followed: ["idle", "false", ""],
    reports: ["reconcile"],
    goesOn: () => {
      byId("host").dispatchEvent(new Event("stop"));
      expect(read("host", "data-state")).toEqual(["idle"]);
      expect(read("mark", "hidden")).toEqual([""]);
    },
  },
  {
    name: "idle",
    identifier: "stimeo--idle",
    controller: IdleController,
    page: idle(),
    // The clock decides the phase, whatever the server renders.
    changed: idle({ prompt: "", phase: 'data-idle="true"' }),
    derived: idle({ prompt: 'hidden="until-found"' }),
    act: () => delay(25),
    shows: () => [
      ...read("host", "data-prompt", "data-idle"),
      ...read("prompt", "hidden"),
      ...read("idle", "hidden"),
    ],
    acted: ["true", null, null, ""],
    followed: ["true", null, null, ""],
    goesOn: () => {
      byId("host").dispatchEvent(new Event("answer"));
      expect(read("host", "data-prompt")).toEqual([null]);
      expect(read("prompt", "hidden")).toEqual([""]);
    },
  },
  {
    name: "popover",
    identifier: "stimeo--popover",
    controller: PopoverController,
    page: popover(),
    changed: popover('hidden="until-found"'),
    derived: popover("hidden", "mixed"),
    act: () => byId("trigger").click(),
    shows: () => [...read("trigger", "aria-expanded"), ...read("panel", "hidden", "tabindex")],
    acted: ["true", null, "-1"],
    followed: ["false", "", null],
    goesOn: () => {
      byId("panel").focus();
      pressEscape();
      expect(read("panel", "hidden", "tabindex")).toEqual(["", null]);
      expect(document.activeElement).toBe(byId("trigger"));
    },
  },
  {
    ...separates,
    name: "separator",
    page: separator(declared(50)),
    changed: separator(declared(70)),
    derived: separator(`${declared(50)} aria-valuenow="50" tabindex="-1" role="presentation"`),
  },
  {
    ...separates,
    name: "separator that took its values from its ARIA",
    page: separator(authored(50)),
    changed: separator(authored(70)),
    derived: separator(`${authored(50)} tabindex="-1" role="presentation"`),
  },
  {
    name: "countdown",
    identifier: "stimeo--countdown",
    controller: CountdownController,
    page: countdown("running"),
    changed: countdown("complete"),
    derived: countdown("running", { reading: "59" }),
    act: () => {
      byId("host").dispatchEvent(new Event("pause"));
    },
    shows: () => read("host", "data-state"),
    acted: ["paused"],
    followed: ["paused"],
    goesOn: () => {
      byId("host").dispatchEvent(new Event("resume"));
      expect(read("host", "data-state")).toEqual(["running"]);
    },
  },
  {
    name: "accordion",
    identifier: "stimeo--accordion",
    controller: AccordionController,
    page: accordion(),
    changed: accordion({ hidden: 'hidden="until-found"' }),
    derived: accordion({ expanded: "mixed", labels: ["", "hidden"] }),
    act: () => byId("trigger").click(),
    shows: () => [
      ...read("trigger", "aria-expanded"),
      ...["panel", "less", "more"].flatMap((id) => read(id, "hidden")),
    ],
    acted: ["true", null, null, ""],
    followed: ["false", "until-found", "", null],
    goesOn: () => {
      byId("trigger").click();
      expect(read("trigger", "aria-expanded")).toEqual(["false"]);
      expect(read("panel", "hidden")).toEqual([""]);
    },
  },
]);

/** A component in each row of a list, which the server renders alike in every row. */
interface Rows {
  readonly name: string;
  readonly identifier: string;
  readonly controller: ControllerConstructor;
  /** The component of one row; `id` is the attribute of the element its state is on. */
  readonly render: (id: string) => string;
  /** Moves the component off what the server rendered, as the user does. */
  readonly act: (row: Element) => void;
  readonly shows: (row: Element) => unknown;
  readonly acted: unknown;
  readonly rendered: unknown;
}

const ROWS: readonly Rows[] = [
  {
    name: "popover",
    identifier: "stimeo--popover",
    controller: PopoverController,
    render: (id) => `
      <div data-controller="stimeo--popover">
        <button type="button" aria-expanded="false" data-stimeo--popover-target="trigger"
                data-action="stimeo--popover#toggle">Remove</button>
        <div ${id} role="dialog" aria-label="Remove" hidden data-stimeo--popover-target="panel">
          <button type="button">Remove for good</button>
        </div>
      </div>`,
    act: (row) => query("[aria-expanded]", row).click(),
    shows: (row) => [
      query("[aria-expanded]", row).getAttribute("aria-expanded"),
      query("[role=dialog]", row).hidden,
    ],
    acted: ["true", false],
    rendered: ["false", true],
  },
  {
    name: "spinner",
    identifier: "stimeo--spinner",
    controller: SpinnerController,
    render: (id) => `
      <div ${id} data-controller="stimeo--spinner">
        <button type="button" data-action="stimeo--spinner#start">Load</button>
        <p class="region" data-stimeo--spinner-target="region">Results</p>
        <p class="mark" hidden data-stimeo--spinner-target="indicator">Loading</p>
      </div>`,
    act: (row) => query("button", row).click(),
    shows: (row) => [
      query("[data-controller]", row).getAttribute("data-state"),
      query(".region", row).getAttribute("aria-busy") === "true",
      query(".mark", row).hidden,
    ],
    acted: ["loading", true, false],
    rendered: ["idle", false, true],
  },
  {
    name: "countdown",
    identifier: "stimeo--countdown",
    controller: CountdownController,
    render: (id) => `
      <div ${id} data-controller="stimeo--countdown" role="timer" data-state="running"
           data-stimeo--countdown-deadline-value="2126-06-06T00:01:00Z">
        <button type="button" data-action="stimeo--countdown#pause">Pause</button>
      </div>`,
    act: (row) => query("button", row).click(),
    shows: (row) => query("[data-controller]", row).getAttribute("data-state"),
    acted: "paused",
    rendered: "running",
  },
  {
    name: "separator",
    identifier: "stimeo--separator",
    controller: SeparatorController,
    render: (id) => `
      <div ${id} data-controller="stimeo--separator" aria-label="Size" aria-valuenow="50"
           data-stimeo--separator-focusable-value="true"
           data-action="keydown->stimeo--separator#onKeydown"></div>`,
    act: (row) => {
      press(query("[data-controller]", row), "ArrowUp");
    },
    shows: (row) => query("[data-controller]", row).getAttribute("aria-valuenow"),
    acted: "51",
    rendered: "50",
  },
];

describe.each(ROWS)("$name in the rows of a list", (fixture) => {
  let application: Application;

  const render = (names: readonly string[], identified: boolean) => {
    const list = document.createElement("ul");
    list.id = "list";
    list.innerHTML = names
      .map((name) => {
        const [row, state] = identified ? [`id="row-${name}"`, `id="state-${name}"`] : ["", ""];
        return `<li ${row}><h3>${name}</h3>${fixture.render(state)}</li>`;
      })
      .join("");
    return list;
  };
  const shown = () =>
    [...byId("list").children].map((row) => [query("h3", row).textContent, fixture.shows(row)]);

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  describe.each([
    ["the server renders them again", "ABC", "ABC"],
    ["the first one goes", "ABC", "BC"],
    ["two change places", "ABC", "BAC"],
    ["another comes first", "ABC", "ZABC"],
    ["the only one comes again", "A", "A"],
    ["the only one gives way to another", "A", "B"],
  ])("where %s", (_, before, after) => {
    it.each([
      ["keeps the state of the row it is in with an id", true],
      ["follows the server without one", false],
    ])("%s", async (_, identified) => {
      document.body.replaceChildren(render([...before], identified));
      application = Application.start();
      application.register(fixture.identifier, fixture.controller);
      await tick();
      fixture.act(byId("list").children[0] as Element);
      expect(shown()[0]).toEqual(["A", fixture.acted]);

      morphElement(byId("list"), render([...after], identified));
      await tick();

      const { acted, rendered } = fixture;
      expect(shown()).toEqual(
        [...after].map((name) => [name, identified && name === "A" ? acted : rendered]),
      );
    });
  });
});

describe.each([
  ["panels", true],
  ["triggers", false],
  ["hosts", false],
] as const)("popover in the rows of a list whose %s alone have an id", (holder, isKept) => {
  let application: Application;

  const render = (names: string) => {
    const id = (element: typeof holder, name: string) =>
      element === holder ? `id="remove-${name}"` : "";
    const list = document.createElement("ul");
    list.id = "list";
    list.innerHTML = [...names]
      .map(
        (name) => `
          <li ${id("hosts", name)} data-controller="stimeo--popover">
            <button ${id("triggers", name)} type="button" aria-expanded="false"
                    data-stimeo--popover-target="trigger"
                    data-action="stimeo--popover#toggle">${name}</button>
            <div ${id("panels", name)} role="dialog" aria-label="Remove ${name}" hidden
                 data-stimeo--popover-target="panel">
              <button type="button">Remove ${name} for good</button>
            </div>
          </li>`,
      )
      .join("");
    return list;
  };

  afterEach(() => {
    disconnectAndStopApplication(application);
    document.body.innerHTML = "";
  });

  // Turbo renders the next row into the one that has focus, and puts that row's panel there.
  describe.each([
    ["renders them again", "ABC"],
    ["drops the first one", "BC"],
    ["swaps two", "BAC"],
    ["puts another first", "ZABC"],
  ])("where a morph %s", (_, after) => {
    it.each(["panel", "trigger"])(
      `shows ${isKept ? "the open one in its own row" : "none open"}, focus on the %s`,
      async (focused) => {
        document.body.replaceChildren(render("ABC"));
        application = Application.start();
        application.register("stimeo--popover", PopoverController);
        await tick();
        const trigger = query("[aria-expanded]");
        trigger.click();
        expect(document.activeElement?.textContent).toBe("Remove A for good");
        if (focused === "trigger") trigger.focus();

        morphElement(byId("list"), render(after));
        await tick();

        const shown = [...byId("list").children].map((row) => [
          query("button", row).textContent,
          query("button", row).getAttribute("aria-expanded"),
          query("[role=dialog]", row).getAttribute("aria-label"),
          query("[role=dialog]", row).hidden,
        ]);
        expect(shown).toEqual(
          [...after].map((name) => {
            const isOpen = isKept && name === "A";
            return [name, String(isOpen), `Remove ${name}`, !isOpen];
          }),
        );
      },
    );
  });
});
