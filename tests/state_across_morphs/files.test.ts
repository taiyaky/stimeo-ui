import { describe, expect, it } from "vitest";
import { DirectUploadController } from "../../src/controllers/direct_upload_controller";
import { FileDropzoneController } from "../../src/controllers/file_dropzone_controller";
import {
  cleanUpMorphPage,
  events,
  listen,
  morphs,
  refresh,
  start,
} from "../helpers/component_morphs";
import { byId, query } from "../helpers/dom";
import { tick } from "../helpers/timing";

/** Components that show files the server does not know about yet, across Turbo morphs. */

cleanUpMorphPage();

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];

describe("direct-upload across Turbo morphs", () => {
  const target = (part: string) => `data-stimeo--direct-upload-target="${part}"`;
  const page = ({ attached = "", row = "" } = {}) => `
    <form id="form"><input id="file" type="file" aria-label="File">
      <div data-controller="stimeo--direct-upload">
        <div id="list" ${target("list")}>${attached}</div>
        <template ${target("row")}><div role="progressbar" ${row} aria-valuemin="0" aria-valuemax="100">
          <span data-field="name"></span><button type="button">Hide</button></div></template>
      </div></form>
    <form id="other"></form>`;
  const upload = (type: string, id: number, detail: object = {}) =>
    byId("file").dispatchEvent(
      new CustomEvent(`direct-upload:${type}`, {
        bubbles: true,
        cancelable: true,
        detail: { id, file: { name: `${id}.txt` }, ...detail },
      }),
    );
  const submitted = (id: string, success: boolean) =>
    byId(id).dispatchEvent(
      new CustomEvent("turbo:submit-end", { bubbles: true, detail: { success } }),
    );
  const rows = () =>
    all('[role="progressbar"]').map((row) => [
      row.getAttribute("aria-label"),
      row.dataset.uploadState,
      row.getAttribute("aria-valuenow"),
    ]);
  const overall = () => {
    const host = query("[data-controller]");
    const property = host.style.getPropertyValue("--stimeo--upload-progress");
    return [host.dataset.uploadProgress, property];
  };
  const begin = async (options: Parameters<typeof page>[0] = {}) => {
    await start(page(options), { "direct-upload": DirectUploadController });
    listen("stimeo--direct-upload:reconcile");
    upload("initialize", 1);
    upload("progress", 1, { progress: 100 });
    upload("end", 1);
    upload("progress", 2, { progress: 40 });
  };
  const going = [
    ["1.txt", "done", "100"],
    ["2.txt", "uploading", "40"],
  ];

  it.each(morphs)("keeps every row, running or done, in %s", async (_, morph) => {
    await begin();
    const [, running] = all('[role="progressbar"]');
    query("button", running).focus();
    for (const _ of [1, 2]) await morph(page());
    expect([rows(), overall()]).toEqual([going, ["70", "70%"]]);
    expect(document.activeElement).toBe(query("button", running));
    upload("progress", 2, { progress: 60 });
    expect(all('[role="progressbar"]')[1]).toBe(running);
    expect([rows()[1], overall()]).toEqual([
      ["2.txt", "uploading", "60"],
      ["80", "80%"],
    ]);
    expect(events).toEqual([]);
  });

  it("leaves what the form attached to the server once it was sent", async () => {
    await begin();
    submitted("form", true);
    expect(rows()).toEqual(going);
    query("button").focus();
    await refresh(page({ attached: '<div id="attached">1.txt</div>' }));
    expect([rows(), overall()]).toEqual([[], [undefined, ""]]);
    expect(byId("list").textContent).toBe("1.txt");
    expect(document.activeElement).toBe(byId("file"));
    upload("initialize", 3);
    await refresh(page({ attached: '<div id="attached">1.txt</div>' }));
    expect(rows()).toEqual([["3.txt", "uploading", "0"]]);
  });

  it.each([
    ["the server refused the form", "form", false],
    ["another form was sent", "other", true],
  ])("keeps the rows after %s", async (_, form, success) => {
    await begin();
    submitted(form, success);
    await refresh(page());
    expect(rows()).toEqual(going);
  });

  it("shows what the server puts into the list beside the rows", async () => {
    await begin();
    const attached = '<div role="note">0.txt</div>';
    for (const _ of [1, 2]) await refresh(page({ attached }));
    expect(all('[role="note"]').map(({ textContent }) => textContent)).toEqual(["0.txt"]);
    expect(rows()).toEqual(going);
  });

  it("keeps an id its author gave a row", async () => {
    await start(page({ row: 'id="upload"' }), { "direct-upload": DirectUploadController });
    upload("initialize", 1);
    expect(query('[role="progressbar"]').id).toBe("upload");
  });

  it("takes no other element for a row, and none after it left the page", async () => {
    await begin();
    byId("list").insertAdjacentHTML("beforeend", "<p>Page</p>");
    await refresh(page());
    expect(all("p")).toEqual([]);
    query("[data-controller]").removeAttribute("data-controller");
    await tick();
    await refresh(page());
    expect(rows()).toEqual([]);
  });
});

describe("file-dropzone across Turbo morphs", () => {
  it.each(morphs)("keeps showing that a file is dragged over the zone, in %s", async (_, morph) => {
    const page = `<div data-controller="stimeo--file-dropzone">
      <div id="zone" data-stimeo--file-dropzone-target="zone"
        data-action="dragover->stimeo--file-dropzone#onDragOver dragleave->stimeo--file-dropzone#onDragLeave">
        <input type="file" aria-label="Files" data-stimeo--file-dropzone-target="input"></div>
      <ul aria-label="Selected" data-stimeo--file-dropzone-target="list"></ul></div>`;
    await start(page, { "file-dropzone": FileDropzoneController });
    byId("zone").dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
    expect(byId("zone").hasAttribute("data-dragover")).toBe(true);
    for (const _ of [1, 2]) await morph(page);
    expect(byId("zone").hasAttribute("data-dragover")).toBe(true);
    byId("zone").dispatchEvent(new Event("dragleave", { bubbles: true }));
    await morph(page);
    expect(byId("zone").hasAttribute("data-dragover")).toBe(false);
  });

  it.each(morphs)("shows both marks again on a zone without an id, in %s", async (_, morph) => {
    const page = `<div data-controller="stimeo--file-dropzone">
      <div data-stimeo--file-dropzone-target="zone" data-action="drop->stimeo--file-dropzone#onDrop
        dragover->stimeo--file-dropzone#onDragOver dragleave->stimeo--file-dropzone#onDragLeave">
        <input type="file" accept="image/*" aria-label="Files" data-stimeo--file-dropzone-target="input"></div>
      <ul aria-label="Selected" data-stimeo--file-dropzone-target="list"></ul></div>`;
    await start(page, { "file-dropzone": FileDropzoneController });
    const zone = () => query('[data-stimeo--file-dropzone-target="zone"]');
    const marks = () =>
      ["data-dragover", "data-stimeo--file-dropzone-invalid"].map((name) =>
        zone().hasAttribute(name),
      );
    const refused = new Event("drop", { bubbles: true, cancelable: true });
    const files = [new File(["text"], "notes.txt", { type: "text/plain" })];
    Object.defineProperty(refused, "dataTransfer", { value: { files } });
    zone().dispatchEvent(refused);
    zone().dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
    expect(marks()).toEqual([true, true]);

    for (const _ of [1, 2]) await morph(page);
    expect(marks()).toEqual([true, true]);

    zone().dispatchEvent(new Event("dragleave", { bubbles: true }));
    await morph(page);
    expect(marks()).toEqual([false, true]);
  });
});
