import { vi } from "vitest";
import { AvatarController } from "../src/controllers/avatar_controller";
import { BreadcrumbController } from "../src/controllers/breadcrumb_controller";
import { BulkSelectController } from "../src/controllers/bulk_select_controller";
import { EditableController } from "../src/controllers/editable_controller";
import { FileDropzoneController } from "../src/controllers/file_dropzone_controller";
import { NetworkStatusController } from "../src/controllers/network_status_controller";
import { NumberInputController } from "../src/controllers/number_input_controller";
import { OverflowMenuController } from "../src/controllers/overflow_menu_controller";
import { PasswordRevealController } from "../src/controllers/password_reveal_controller";
import { byId } from "./helpers/dom";
import { host } from "./helpers/former_first";
import { type Actions, describeTargetGap } from "./helpers/target_gap";

const toggle = (controller: Actions) => void controller.toggle?.();

const reveal = (input: string, button: string) =>
  host(
    "password-reveal",
    `<input id="${input}" type="password" aria-label="Password"
            data-stimeo--password-reveal-target="input">
     <button id="${button}" type="button" aria-label="Show password"
             data-stimeo--password-reveal-target="toggle"></button>`,
  );

const editable = (display: string, input: string) =>
  host(
    "editable",
    `<button id="${display}" type="button" data-stimeo--editable-target="display">Title</button>
     <input id="${input}" aria-label="Title" data-stimeo--editable-target="input">`,
  );
const edit = (controller: Actions) => void controller.edit?.();
const cancel = (controller: Actions) => void controller.cancel?.();

const banners = (offline: string, online: string) =>
  host(
    "network-status",
    `<p id="${offline}" data-stimeo--network-status-target="offline">Offline</p>
     <p id="${online}" data-stimeo--network-status-target="online">Back online</p>`,
  );
const goes = (state: "online" | "offline") => () => {
  Object.defineProperty(navigator, "onLine", { value: state === "online", configurable: true });
  window.dispatchEvent(new Event(state));
};
const startsOnline = () =>
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });

const bulk = (all: string, bar: string, count: string) =>
  host(
    "bulk-select",
    `<input id="${all}" type="checkbox" aria-label="All" data-stimeo--bulk-select-target="all">
     <input id="one" type="checkbox" aria-label="One" data-stimeo--bulk-select-target="item">
     <div id="${bar}" data-stimeo--bulk-select-target="bar">Actions</div>
     <output id="${count}" data-stimeo--bulk-select-target="count"></output>`,
  );
const checks = (checked: boolean) => () => {
  const row = byId("one") as HTMLInputElement;
  row.checked = checked;
  row.dispatchEvent(new Event("change", { bubbles: true }));
};

const avatar = (image: string, fallback: string) =>
  host(
    "avatar",
    `<img id="${image}" src="/jane.png" alt="" data-stimeo--avatar-target="image">
     <span id="${fallback}" data-stimeo--avatar-target="fallback">JD</span>`,
  );
/** Reports a load or an error of the image the component shows, which has finished either way. */
const image = (action: "onLoad" | "onError") => (controller: Actions) => {
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
    action === "onLoad" ? 64 : 0,
  );
  const currentTarget =
    document.querySelector('[data-stimeo--avatar-target="image"]') ?? document.querySelector("img");
  void controller[action]?.({ currentTarget });
};

const crumbs = (list: string, ellipsis: string, trigger: string) =>
  host(
    "breadcrumb",
    `<ol id="${list}" data-stimeo--breadcrumb-target="list">
       <li><a href="/">Home</a></li>
       <li id="${ellipsis}" data-stimeo--breadcrumb-target="ellipsis">
         <button id="${trigger}" type="button" data-stimeo--breadcrumb-target="trigger">…</button>
       </li>
       <li data-stimeo--breadcrumb-target="collapsible"><a href="/a">Section</a></li>
       <li aria-current="page">Item</li>
     </ol>`,
  );
/** Gives every element a content of `width` pixels in a box of 100. */
const measures = (width: number) => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(width);
};
const resizes = (width: number) => (controller: Actions) => {
  measures(width);
  void controller.update?.();
};

const quantity = `<label for="held">Quantity</label>${host(
  "number-input",
  `<input id="held" type="text" role="spinbutton" value="3"
          data-stimeo--number-input-target="input">
   <button type="button" data-stimeo--number-input-target="increment">+</button>
   <button type="button" data-stimeo--number-input-target="decrement">−</button>`,
  'data-stimeo--number-input-max-value="4"',
)}`;
const increment = (controller: Actions) => void controller.increment?.();
const decrement = (controller: Actions) => void controller.decrement?.();

const toolbar = host(
  "overflow-menu",
  `<div data-stimeo--overflow-menu-target="items">
     <button type="button">Cut</button><button type="button">Copy</button>
   </div>
   <div id="held" data-stimeo--overflow-menu-target="more">
     <button type="button" data-stimeo--menu-target="trigger">More</button>
     <div role="menu" aria-label="More" data-stimeo--menu-target="menu"></div>
   </div>`,
);
/** Gives every button 60 pixels in a bar of `width`. */
const fits = (width: number) => (controller: Actions) => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(60);
  void controller.update?.();
};

const dropzone = (zone: string, input: string) =>
  host(
    "file-dropzone",
    `<div id="${zone}" data-stimeo--file-dropzone-target="zone">
       <input id="${input}" type="file" multiple aria-label="Files"
              data-stimeo--file-dropzone-target="input">
     </div>
     <ul data-stimeo--file-dropzone-target="list"></ul>
     <template data-stimeo--file-dropzone-target="itemTemplate">
       <li data-stimeo--file-dropzone-target="item">
         <span data-stimeo--file-dropzone-target="name"></span>
         <button type="button" aria-label="Remove {name}"
                 data-stimeo--file-dropzone-target="remove">×</button>
       </li>
     </template>`,
  );
const drags = (action: "onDragOver" | "onDragLeave") => (controller: Actions) =>
  void controller[action]?.({ defaultPrevented: false, preventDefault: () => {} });
const drops = (controller: Actions) =>
  void controller.onDrop?.({
    defaultPrevented: false,
    preventDefault: () => {},
    dataTransfer: { files: [new File(["a"], "a.txt")] },
  });
const removes = () =>
  document.querySelector<HTMLElement>('ul [data-stimeo--file-dropzone-target="remove"]')?.click();

describeTargetGap([
  [
    "overflow-menu: more",
    {
      identifier: "stimeo--overflow-menu",
      controller: OverflowMenuController,
      markup: toolbar,
      target: "more",
      open: fits(100),
      close: fits(500),
      attributes: ["hidden"],
      former: "authored",
    },
  ],
  [
    "file-dropzone: zone",
    {
      identifier: "stimeo--file-dropzone",
      controller: FileDropzoneController,
      markup: dropzone("held", "input"),
      target: "zone",
      open: drags("onDragOver"),
      close: drags("onDragLeave"),
      attributes: ["data-dragover"],
    },
  ],
  [
    "file-dropzone: input",
    {
      identifier: "stimeo--file-dropzone",
      controller: FileDropzoneController,
      markup: dropzone("zone", "held"),
      target: "input",
      open: drops,
      close: removes,
      attributes: [".files.length"],
      kept: true,
    },
  ],
  [
    "avatar: image",
    {
      identifier: "stimeo--avatar",
      controller: AvatarController,
      markup: avatar("held", "fallback"),
      target: "image",
      open: image("onLoad"),
      close: image("onError"),
      attributes: ["hidden"],
    },
  ],
  [
    "avatar: fallback",
    {
      identifier: "stimeo--avatar",
      controller: AvatarController,
      markup: avatar("image", "held"),
      target: "fallback",
      open: image("onError"),
      close: image("onLoad"),
      attributes: ["hidden"],
    },
  ],
  [
    "breadcrumb: trigger",
    {
      identifier: "stimeo--breadcrumb",
      controller: BreadcrumbController,
      markup: crumbs("list", "ellipsis", "held"),
      target: "trigger",
      setup: () => measures(300),
      open: toggle,
      close: toggle,
      attributes: ["aria-expanded"],
      former: "same",
    },
  ],
  [
    "breadcrumb: ellipsis",
    {
      identifier: "stimeo--breadcrumb",
      controller: BreadcrumbController,
      markup: crumbs("list", "held", "trigger"),
      target: "ellipsis",
      open: resizes(300),
      close: resizes(100),
      attributes: ["hidden"],
    },
  ],
  [
    "breadcrumb: list",
    {
      identifier: "stimeo--breadcrumb",
      controller: BreadcrumbController,
      markup: crumbs("held", "ellipsis", "trigger"),
      target: "list",
      open: resizes(300),
      close: resizes(100),
      attributes: [],
    },
  ],
  [
    "number-input: ARIA",
    {
      identifier: "stimeo--number-input",
      controller: NumberInputController,
      markup: quantity,
      target: "input",
      open: increment,
      close: decrement,
      attributes: ["aria-valuenow", "aria-valuemax"],
      former: "before",
      carries: true,
    },
  ],
  [
    "number-input: value",
    {
      identifier: "stimeo--number-input",
      controller: NumberInputController,
      markup: quantity,
      target: "input",
      open: increment,
      close: decrement,
      attributes: [".value"],
      former: "before",
      kept: true,
      carries: true,
    },
  ],
  [
    "password-reveal: input",
    {
      identifier: "stimeo--password-reveal",
      controller: PasswordRevealController,
      markup: reveal("held", "toggle"),
      target: "input",
      open: toggle,
      close: toggle,
      attributes: ["type"],
    },
  ],
  [
    "password-reveal: toggle",
    {
      identifier: "stimeo--password-reveal",
      controller: PasswordRevealController,
      markup: reveal("input", "held"),
      target: "toggle",
      open: toggle,
      close: toggle,
      attributes: ["aria-pressed"],
      former: "same",
    },
  ],
  [
    "editable: display",
    {
      identifier: "stimeo--editable",
      controller: EditableController,
      markup: editable("held", "input"),
      target: "display",
      open: edit,
      close: cancel,
      attributes: ["hidden"],
    },
  ],
  [
    "editable: input",
    {
      identifier: "stimeo--editable",
      controller: EditableController,
      markup: editable("display", "held"),
      target: "input",
      open: edit,
      close: cancel,
      attributes: ["hidden"],
    },
  ],
  [
    "editable: the draft in the input",
    {
      identifier: "stimeo--editable",
      controller: EditableController,
      markup: editable("display", "held"),
      target: "input",
      open: edit,
      close: cancel,
      attributes: [".value"],
      idle: "close",
      former: "own",
      kept: true,
    },
  ],
  [
    "network-status: offline",
    {
      identifier: "stimeo--network-status",
      controller: NetworkStatusController,
      markup: banners("held", "online"),
      target: "offline",
      setup: startsOnline,
      open: goes("offline"),
      close: goes("online"),
      attributes: ["hidden"],
    },
  ],
  [
    "network-status: online",
    {
      identifier: "stimeo--network-status",
      controller: NetworkStatusController,
      markup: banners("offline", "held"),
      target: "online",
      setup: startsOnline,
      // Only a connection that comes back is worth the banner.
      open: () => {
        goes("offline")();
        goes("online")();
      },
      close: goes("offline"),
      attributes: ["hidden"],
    },
  ],
  [
    "bulk-select: bar",
    {
      identifier: "stimeo--bulk-select",
      controller: BulkSelectController,
      markup: bulk("all", "held", "count"),
      target: "bar",
      open: checks(true),
      close: checks(false),
      attributes: ["hidden"],
    },
  ],
  [
    "bulk-select: all",
    {
      identifier: "stimeo--bulk-select",
      controller: BulkSelectController,
      markup: bulk("held", "bar", "count"),
      target: "all",
      open: checks(true),
      close: checks(false),
      attributes: [".checked"],
      former: "same",
      kept: true,
    },
  ],
  [
    "bulk-select: count",
    {
      identifier: "stimeo--bulk-select",
      controller: BulkSelectController,
      markup: bulk("all", "bar", "held"),
      target: "count",
      open: checks(true),
      close: checks(false),
      attributes: [".textContent"],
      former: "same",
      kept: true,
    },
  ],
]);
