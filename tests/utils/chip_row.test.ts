import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChipRow } from "../../src/utils/chip_row";
import { keyEvent, press as pressKey } from "../helpers/keyboard";

/** Behavioral tests for delegated, replaceable removable-chip rows. */
describe("ChipRow", () => {
  let chipRow: ChipRow;
  let remove: ReturnType<typeof vi.fn<(index: number) => void>>;
  let getItems: ReturnType<typeof vi.fn<() => HTMLElement[]>>;

  const items = () => Array.from(document.querySelectorAll<HTMLElement>("[data-chip]"));
  const buttons = () => items().map((item) => item.querySelector("button") as HTMLButtonElement);
  const root = () => document.querySelector<HTMLElement>("#root") as HTMLElement;
  const row = () => document.querySelector<HTMLElement>("#row") as HTMLElement;
  const input = () => document.querySelector<HTMLInputElement>("#input") as HTMLInputElement;

  beforeEach(() => {
    document.body.innerHTML = `
      <div id="root">
        <div id="row">
          <span data-chip><button type="button" tabindex="0"><span>A</span></button></span>
          <span data-chip><button type="button" tabindex="-1"><span>B</span></button></span>
          <button id="clear" type="button">Clear all</button>
        </div>
        <input id="input">
      </div>`;
    remove = vi.fn<(index: number) => void>();
    getItems = vi.fn(items);
    chipRow = new ChipRow({
      getDirectionElement: row,
      getItems,
      onRemove: remove,
      focusAfterEnd: () => input().focus(),
    });
    chipRow.connect(document.querySelector<HTMLElement>("#row") as HTMLElement);
  });

  afterEach(() => {
    chipRow.disconnect();
    document.body.innerHTML = "";
  });

  it("delegates a nested remove-button click by chip index", () => {
    buttons()[1]
      ?.querySelector("span")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(remove).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("ignores buttons that do not belong to a declared chip item", () => {
    const clear = document.querySelector<HTMLButtonElement>("#clear") as HTMLButtonElement;
    clear.click();

    const keydown = keyEvent("ArrowRight");
    pressKey(clear, keydown);

    expect(remove).not.toHaveBeenCalled();
    expect(keydown.defaultPrevented).toBe(false);
    expect(chipRow.buttons).toEqual(buttons());
  });

  it("uses a consumer-declared remove button instead of another chip button", () => {
    chipRow.disconnect();
    for (const item of items()) {
      item.insertAdjacentHTML("afterbegin", '<button type="button" data-info>Info</button>');
      item
        .querySelector<HTMLButtonElement>("button:not([data-info])")
        ?.setAttribute("data-remove", "");
    }
    chipRow = new ChipRow({
      getDirectionElement: row,
      getItems,
      getButton: (item) => item.querySelector<HTMLButtonElement>("button[data-remove]"),
      onRemove: remove,
      focusAfterEnd: () => input().focus(),
    });
    chipRow.connect(document.querySelector<HTMLElement>("#row") as HTMLElement);

    const first = items()[0] as HTMLElement;
    const info = first.querySelector<HTMLButtonElement>("button[data-info]") as HTMLButtonElement;
    const removeButton = first.querySelector<HTMLButtonElement>(
      "button[data-remove]",
    ) as HTMLButtonElement;
    info.click();
    pressKey(info, "Delete");
    expect(remove).not.toHaveBeenCalled();

    removeButton.click();
    expect(remove).toHaveBeenCalledExactlyOnceWith(0);
    expect(chipRow.buttons).toEqual(
      items().map((item) => item.querySelector<HTMLButtonElement>("button[data-remove]")),
    );
  });

  it("ignores a delegated event whose target is not an element", () => {
    chipRow.disconnect();
    const row = document.querySelector<HTMLElement>("#row") as HTMLElement;
    const addEventListener = vi.spyOn(row, "addEventListener");
    chipRow.connect(row);
    const listener = addEventListener.mock.calls.find(([type]) => type === "click")?.[1];

    if (typeof listener === "function") {
      listener({ target: document.createTextNode("text") } as unknown as MouseEvent);
    } else {
      throw new Error("ChipRow did not register its delegated click listener");
    }

    expect(remove).not.toHaveBeenCalled();
  });

  it("omits declared chip items that do not contain a remove button", () => {
    document
      .querySelector<HTMLElement>("#row")
      ?.insertAdjacentHTML(
        "afterbegin",
        '<span data-chip><span aria-hidden="true">No action</span></span>',
      );

    expect(chipRow.buttons).toEqual(buttons().filter(Boolean));
    expect(chipRow.length).toBe(2);
    expect(chipRow.lastIndex).toBe(2);

    chipRow.buttons[0]?.click();
    expect(remove).toHaveBeenCalledExactlyOnceWith(1);

    expect(chipRow.focusBeside(1)).toBe(true);
    expect(document.activeElement).toBe(chipRow.buttons[1]);
    expect(chipRow.focusBeside(2)).toBe(true);
    expect(document.activeElement).toBe(chipRow.buttons[0]);
    expect(chipRow.buttons.map((button) => button.tabIndex)).toEqual([0, -1]);
  });

  it("moves logically through the row and hands the end back to the input", () => {
    buttons()[0]?.focus();
    pressKey(buttons()[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(buttons()[1]);

    pressKey(buttons()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(input());
  });

  it.each([
    ["rtl", "ltr", "ArrowRight", "ArrowLeft"],
    ["ltr", "rtl", "ArrowLeft", "ArrowRight"],
  ])(
    "reads %s from the row when the root and focused buttons are %s",
    (direction, opposite, previous, next) => {
      row().style.direction = direction;
      root().style.direction = opposite;
      for (const button of buttons()) button.style.direction = opposite;

      expect(pressKey(buttons()[1] as HTMLElement, previous).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(buttons()[0]);
      expect(buttons().map((button) => button.tabIndex)).toEqual([0, -1]);
      expect(pressKey(buttons()[0] as HTMLElement, previous).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(buttons()[0]);
      expect(pressKey(buttons()[0] as HTMLElement, next).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(buttons()[1]);
      expect(buttons().map((button) => button.tabIndex)).toEqual([-1, 0]);
      expect(pressKey(buttons()[1] as HTMLElement, next).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(input());
    },
  );

  it("reads a live writing-direction change on the next chip key", () => {
    row().style.direction = "ltr";
    pressKey(buttons()[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(buttons()[1]);

    row().style.direction = "rtl";
    pressKey(buttons()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(buttons()[0]);
    pressKey(buttons()[0] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(buttons()[1]);
    pressKey(buttons()[1] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(input());
  });

  it("reads the replacement row's direction after a stale target disconnect", () => {
    const old = row();
    old.style.direction = "ltr";
    // A key on the first row before the swap, so a direction read once cannot pass.
    pressKey(buttons()[0] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(buttons()[1]);
    const replacement = old.cloneNode(true) as HTMLElement;
    replacement.style.direction = "rtl";
    old.replaceWith(replacement);
    chipRow.connect(replacement);
    chipRow.disconnect(old);

    pressKey(buttons()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(buttons()[0]);
    pressKey(buttons()[1] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(input());
  });

  it("reads the chip collection once for one arrow-key operation", () => {
    const first = buttons()[0] as HTMLButtonElement;
    getItems.mockClear();

    pressKey(first, "ArrowRight");

    expect(getItems).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(buttons()[1]);
  });

  it("delegates Delete while respecting already-consumed and modified keys", () => {
    const consumed = keyEvent("Delete");
    consumed.preventDefault();
    pressKey(buttons()[0] as HTMLElement, consumed);
    pressKey(buttons()[0] as HTMLElement, "ArrowRight", { ctrlKey: true });
    expect(remove).not.toHaveBeenCalled();

    pressKey(buttons()[0] as HTMLElement, "Delete");
    expect(remove).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("keeps a replacement row bound when the stale target disconnects later", () => {
    const old = document.querySelector<HTMLElement>("#row") as HTMLElement;
    const replacement = old.cloneNode(true) as HTMLElement;
    old.replaceWith(replacement);

    chipRow.connect(replacement);
    chipRow.disconnect(old);
    replacement.querySelector<HTMLButtonElement>("button")?.click();

    expect(remove).toHaveBeenCalledExactlyOnceWith(0);
    old.querySelector<HTMLButtonElement>("button")?.click();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("moves delegation to a new container instead of adding a second one", () => {
    chipRow.connect(root());
    buttons()[0]?.click();

    expect(remove).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("consumes each key it acts on, and leaves ArrowLeft on the first chip to the browser", () => {
    const press = (button: HTMLButtonElement | undefined, key: string): boolean => {
      const event = keyEvent(key);
      pressKey(button as HTMLElement, event);
      return event.defaultPrevented;
    };

    expect(press(buttons()[0], "ArrowLeft")).toBe(false);
    expect(press(buttons()[1], "ArrowLeft")).toBe(true);
    expect(press(buttons()[0], "ArrowRight")).toBe(true);
    expect(press(buttons()[1], "ArrowRight")).toBe(true);
    expect(press(buttons()[0], "Delete")).toBe(true);
    expect(press(buttons()[0], "Backspace")).toBe(true);
  });

  it("leaves listener order unchanged when connecting the same row again", () => {
    const calls: string[] = [];
    remove.mockImplementation(() => calls.push("chip-row"));
    const row = document.querySelector<HTMLElement>("#row") as HTMLElement;
    row.addEventListener("click", () => calls.push("consumer"));

    chipRow.connect(row);
    buttons()[0]?.click();

    expect(calls).toEqual(["chip-row", "consumer"]);
  });

  it("seeds and re-homes the single Tab stop ahead of a removal", () => {
    for (const button of buttons()) button.tabIndex = 0;
    chipRow.ensureTabStop();
    expect(buttons().map((button) => button.tabIndex)).toEqual([0, -1]);

    for (const button of buttons()) button.tabIndex = -1;
    chipRow.ensureTabStop();
    expect(buttons().map((button) => button.tabIndex)).toEqual([0, -1]);

    expect(chipRow.focusBeside(1)).toBe(true);
    expect(document.activeElement).toBe(buttons()[0]);
    items()[1]?.remove();

    expect(chipRow.focusBeside(0)).toBe(false);
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it("preserves the first authored Tab stop when normalizing duplicates", () => {
    document
      .querySelector<HTMLElement>("#clear")
      ?.insertAdjacentHTML(
        "beforebegin",
        '<span data-chip><button type="button" tabindex="0">C</button></span>',
      );
    const [first, second, third] = buttons() as [
      HTMLButtonElement,
      HTMLButtonElement,
      HTMLButtonElement,
    ];
    first.tabIndex = -1;
    second.tabIndex = 0;
    third.tabIndex = 0;

    chipRow.ensureTabStop();

    expect(buttons().map((button) => button.tabIndex)).toEqual([-1, 0, -1]);
  });

  it.each(["explicit", "native"])(
    "keeps the only zero-tabindex stop when its tabindex is %s",
    (tabStop) => {
      const [first, second] = buttons() as [HTMLButtonElement, HTMLButtonElement];
      first.setAttribute("tabindex", "-2");
      if (tabStop === "native") second.removeAttribute("tabindex");
      else second.setAttribute("tabindex", "0");

      chipRow.ensureTabStop();
      chipRow.ensureTabStop();

      expect(first.tabIndex).toBeLessThan(0);
      expect(buttons().filter((button) => button.tabIndex === 0)).toEqual([second]);
    },
  );

  it.each(["explicit", "native"])(
    "leaves a valid %s Tab stop quiet and writes when the row needs repair",
    (tabStop) => {
      const [first, second] = buttons() as [HTMLButtonElement, HTMLButtonElement];
      first.tabIndex = -1;
      if (tabStop === "native") second.removeAttribute("tabindex");
      else second.tabIndex = 0;
      const observer = new MutationObserver(() => {});
      observer.observe(row(), { attributes: true, subtree: true, attributeFilter: ["tabindex"] });
      try {
        chipRow.ensureTabStop();
        chipRow.ensureTabStop();
        expect(observer.takeRecords()).toEqual([]);
        expect(buttons().map((button) => button.tabIndex)).toEqual([-1, 0]);

        second.tabIndex = -1;
        observer.takeRecords();
        chipRow.ensureTabStop();
        expect(observer.takeRecords().length).toBeGreaterThan(0);
        expect(buttons().map((button) => button.tabIndex)).toEqual([0, -1]);
        chipRow.ensureTabStop();
        expect(observer.takeRecords()).toEqual([]);
      } finally {
        observer.disconnect();
      }
    },
  );

  it.each([
    ["the first one alone is a Tab stop", [0, -1]],
    ["every one is", [0, 0]],
    ["none is", [-1, -1]],
  ])("puts the Tab stop on the button the user is on where %s", (_, authored) => {
    for (const [index, button] of buttons().entries()) button.tabIndex = authored[index] as number;
    chipRow.ensureTabStop();
    for (const [index, button] of buttons().entries()) button.tabIndex = authored[index] as number;
    buttons()[1]?.focus();

    chipRow.ensureTabStop();

    expect(buttons().map((button) => button.tabIndex)).toEqual([-1, 0]);
  });

  it("normalizes a positive tabindex when no button is the zero-tabindex stop", () => {
    const [first, second] = buttons() as [HTMLButtonElement, HTMLButtonElement];
    first.setAttribute("tabindex", "-2");
    second.setAttribute("tabindex", "5");

    chipRow.ensureTabStop();

    expect(buttons().map((button) => button.getAttribute("tabindex"))).toEqual(["0", "-1"]);
  });

  it("reports that an empty row has no last chip to focus", () => {
    for (const item of items()) item.remove();

    expect(chipRow.focusLast()).toBe(false);
    expect(document.activeElement).not.toBe(input());
  });

  describe("the default button resolution", () => {
    // A chip may be the button rather than contain one. The default resolution has to
    // answer for that shape, or such a row gets no tab stop and no activation.
    let ownRow: ChipRow;

    beforeEach(() => {
      chipRow.disconnect();
      document.body.innerHTML = `
      <div id="root">
        <div id="row">
          <button type="button" data-chip tabindex="-1">A</button>
          <button type="button" data-chip tabindex="-1">B</button>
        </div>
        <input id="input">
      </div>`;
      ownRow = new ChipRow({
        getDirectionElement: row,
        getItems: items,
        onRemove: remove,
        focusAfterEnd: () => input().focus(),
      });
      ownRow.connect(document.querySelector<HTMLElement>("#row") as HTMLElement);
    });

    afterEach(() => ownRow.disconnect());

    it("gives the single tab stop to a chip that is its own button", () => {
      ownRow.ensureTabStop();

      expect(items().map((item) => (item as HTMLButtonElement).tabIndex)).toEqual([0, -1]);
    });

    it("removes the chip that was clicked", () => {
      (items()[1] as HTMLButtonElement).click();

      expect(remove).toHaveBeenCalledWith(1);
    });
  });
});
