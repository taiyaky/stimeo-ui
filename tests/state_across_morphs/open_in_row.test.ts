import { describe, expect, it } from "vitest";
import { AlertDialogController } from "../../src/controllers/alert_dialog_controller";
import { CommandPaletteController } from "../../src/controllers/command_palette_controller";
import { DialogController } from "../../src/controllers/dialog_controller";
import { DrawerController } from "../../src/controllers/drawer_controller";
import { DropdownController } from "../../src/controllers/dropdown_controller";
import { NestedFormController } from "../../src/controllers/nested_form_controller";
import { PopoverController } from "../../src/controllers/popover_controller";
import { cleanUpMorphPage, events, listen, refresh, start } from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { tick } from "../helpers/timing";

/**
 * What the user has open inside a row that has the focus. A row the server renders for the same
 * item stays as it is, so what is open in it stays open with the focus where it was.
 */

cleanUpMorphPage();

const part = (name: string, target: string) => `data-stimeo--${name}-target="${target}"`;
const modal =
  (name: string, role: string, target = "dialog") =>
  (inside: string) =>
    `
  <div id="open-in-row" data-controller="stimeo--${name}">
    <button type="button" id="opener" ${part(name, "trigger")}
      data-action="stimeo--${name}#open">Edit</button>
    <div id="layer" role="${role}" aria-modal="true" aria-label="Edit" hidden
        ${part(name, target)}>
      <button type="button" id="first" data-action="stimeo--${name}#close">Close</button>
      <input id="note" aria-label="Note">${inside}</div></div>`;
const layer = (name: string, target: string) => (inside: string) =>
  `
  <div id="open-in-${name}" data-controller="stimeo--${name}">
    <button type="button" id="opener-of-${name}" aria-expanded="false" ${part(name, "trigger")}
      data-action="stimeo--${name}#toggle">More</button>
    <div id="${name}" hidden ${part(name, target)}>
      <button type="button" id="in-${name}">Copy</button>${inside}</div></div>`;
const drawer = (inside: string) =>
  modal(
    "drawer",
    "dialog",
    "panel",
  )(inside).replace('<div id="layer"', `<div ${part("drawer", "overlay")} hidden></div>$&`);
const palette = (inside: string) => `
  <div id="open-in-row" data-controller="stimeo--command-palette">
    <button type="button" id="opener" data-action="stimeo--command-palette#open">Find</button>
    <div id="layer" role="dialog" aria-modal="true" aria-label="Commands" hidden
        ${part("command-palette", "dialog")}>
      <input id="note" role="combobox" aria-label="Command" ${part("command-palette", "input")}>
      <ul role="listbox" aria-label="Commands" ${part("command-palette", "list")}>
        <li role="option" ${part("command-palette", "option")}>Copy</li></ul>${inside}</div></div>`;

const menu = layer("dropdown", "menu");
const panel = layer("popover", "panel");
const [dialog, alert] = [modal("dialog", "dialog"), modal("alert-dialog", "alertdialog")];

const page = (row: string, list = "div") => `
  <form data-controller="stimeo--nested-form">
    <${list} id="rows-${list}" ${part("nested-form", "list")}>
      ${["a", "b"]
        .map(
          (id) => `<fieldset id="row-${id}"><input id="name-${id}" aria-label="Name">
            ${id === "a" ? row : ""}
            <button type="button" ${part("nested-form", "remove")}>x</button></fieldset>`,
        )
        .join("")}</${list}>
    <template ${part("nested-form", "template")}><fieldset></fieldset></template>
    <button type="button" id="add" ${part("nested-form", "add")}>Add</button></form>`;

const controllers = {
  "alert-dialog": AlertDialogController,
  "command-palette": CommandPaletteController,
  dialog: DialogController,
  drawer: DrawerController,
  dropdown: DropdownController,
  "nested-form": NestedFormController,
  popover: PopoverController,
};

describe.each([
  ["a dialog", dialog(""), ["opener"], "note"],
  ["an alert dialog", alert(""), ["opener"], "note"],
  ["a drawer", drawer(""), ["opener"], "note"],
  ["a command palette", palette(""), ["opener"], "note"],
  ["a dropdown", menu(""), ["opener-of-dropdown"], "in-dropdown"],
  ["a popover", panel(""), ["opener-of-popover"], "in-popover"],
  ["a dropdown in a dialog", dialog(menu("")), ["opener", "opener-of-dropdown"], "in-dropdown"],
  [
    "a dropdown in a popover in a dialog",
    dialog(panel(menu(""))),
    ["opener", "opener-of-popover", "opener-of-dropdown"],
    "in-dropdown",
  ],
])("%s open in a row across Turbo morphs", (_, row, openers, focus) => {
  /** What is visible around the focus, and what has it. */
  const shown = () => ({
    hidden: [...document.querySelectorAll<HTMLElement>("[data-controller] [id]")]
      .filter((each) => each.hidden)
      .map(({ id }) => id),
    focus: document.activeElement?.id,
  });
  const begin = async () => {
    await start(page(row), controllers);
    for (const id of openers) {
      byId(id).click();
      await tick();
    }
    byId(focus).focus();
    await tick();
    listen(
      ...Object.keys(controllers).flatMap((name) =>
        ["open", "close", "cancel", "remove", "reconcile"].map((type) => `stimeo--${name}:${type}`),
      ),
      "focusin",
    );
  };

  it("stays open with the focus where the server renders the row as before", async () => {
    await begin();
    const before = shown();
    expect(before).toEqual({ hidden: [], focus });
    for (const _ of [1, 2]) {
      await refresh(page(row));
      await tick();
      expect(shown()).toEqual(before);
    }
    expect(events).toEqual([]);
  });

  it("closes with the row", async () => {
    await begin();
    await refresh(page("").replace(/<fieldset id="row-a">.*?<\/fieldset>/s, ""));
    await tick();
    expect(document.activeElement).toBe(byId("name-b"));
    expect(query("form").closest("[inert]")).toBeNull();
    expect(byId("add").inert).toBe(false);
  });
});
