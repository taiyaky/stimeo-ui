import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Application, type ControllerConstructor } from "@hotwired/stimulus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlertDialogController } from "../src/controllers/alert_dialog_controller";
import { CommandPaletteController } from "../src/controllers/command_palette_controller";
import { ConfirmController } from "../src/controllers/confirm_controller";
import { DialogController } from "../src/controllers/dialog_controller";
import { DrawerController } from "../src/controllers/drawer_controller";
import { FocusController } from "../src/controllers/focus_controller";
import { SidebarController } from "../src/controllers/sidebar_controller";
import { FocusTrap } from "../src/utils/focus_trap";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/**
 * Each controller that creates a {@link FocusTrap} connects it, provides a dismissal
 * handler and passes itself to the trap on release. During an in-page move, modal
 * controllers keep the trap connected. The focus controller disconnects it and reconnects it.
 */
describe("FocusTrap consumers", () => {
  let application: Application | null = null;

  afterEach(() => {
    if (application) disconnectAndStopApplication(application);
    application = null;
    document.body.innerHTML = "";
    document.body.style.overflow = "";
    vi.restoreAllMocks();
  });

  const consumers: ReadonlyArray<readonly [string, ControllerConstructor, string]> = [
    [
      "stimeo--dialog",
      DialogController,
      '<div data-stimeo--dialog-target="dialog" hidden><button>Close</button></div>',
    ],
    [
      "stimeo--alert-dialog",
      AlertDialogController,
      '<div data-stimeo--alert-dialog-target="dialog" hidden><button>OK</button></div>',
    ],
    [
      "stimeo--confirm",
      ConfirmController,
      '<div data-stimeo--confirm-target="dialog" hidden><button>OK</button></div>',
    ],
    [
      "stimeo--drawer",
      DrawerController,
      '<div data-stimeo--drawer-target="panel" hidden><button>Close</button></div>',
    ],
    [
      "stimeo--command-palette",
      CommandPaletteController,
      '<div data-stimeo--command-palette-target="dialog" hidden><input aria-label="Search" data-stimeo--command-palette-target="input"></div>',
    ],
    [
      "stimeo--sidebar",
      SidebarController,
      '<aside data-stimeo--sidebar-target="panel" aria-label="Main"><a href="#a">A</a></aside>',
    ],
    ["stimeo--focus", FocusController, "<button>Inside</button>"],
  ];

  /** The modules under `directory` that construct a trap, as paths below the source root. */
  function constructing(directory: string, below = ""): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      const name = `${below}${entry.name}`;
      if (entry.isDirectory()) return constructing(path, `${name}/`);
      const constructs =
        name.endsWith(".ts") && /\bnew FocusTrap\(/.test(readFileSync(path, "utf8"));
      return constructs ? [name] : [];
    });
  }

  it("lists every module that constructs a trap, each of them a controller", () => {
    const modules = constructing(join(import.meta.dirname, "../src"));
    const identifiers = modules.map((path) => {
      const name = path.match(/(?:^|\/)([a-z0-9_]+)_controller\.ts$/)?.[1];
      return name ? `stimeo--${name.replaceAll("_", "-")}` : path;
    });
    expect(identifiers.sort()).toEqual(consumers.map(([identifier]) => identifier).sort());
  });

  it("finds in every one of them the way it closes with the place that holds it", () => {
    const root = join(import.meta.dirname, "../src");
    const silent = constructing(root).filter(
      (path) => !/\bonDismiss:/.test(readFileSync(join(root, path), "utf8")),
    );
    expect(silent).toEqual([]);
  });

  it.each(consumers)(
    "%s hands its trap its connect and, with itself as the host, its disconnect",
    async (identifier, controllerClass, inner) => {
      const connect = vi.spyOn(FocusTrap.prototype, "connect");
      const disconnect = vi.spyOn(FocusTrap.prototype, "disconnect");
      document.body.innerHTML = `<div id="root" data-controller="${identifier}">${inner}</div>`;
      application = Application.start();
      application.register(identifier, controllerClass);
      await tick();
      const root = document.getElementById("root") as HTMLElement;
      const controller = application.getControllerForElementAndIdentifier(root, identifier);
      expect(controller).not.toBeNull();
      expect(connect).toHaveBeenCalledTimes(1);
      expect(disconnect).not.toHaveBeenCalled();

      document.body.append(document.createElement("hr"), root);
      await tick();

      // A modal goes on through a move, trap included, and a region that keeps focus starts anew.
      const moves = identifier === "stimeo--focus" ? 1 : 0;
      expect(connect).toHaveBeenCalledTimes(2);
      expect(disconnect).toHaveBeenCalledTimes(moves);
      expect(application.getControllerForElementAndIdentifier(root, identifier)).toBe(controller);

      root.remove();
      await tick();

      expect(disconnect).toHaveBeenCalledTimes(moves + 1);
      expect(disconnect).toHaveBeenCalledWith(controller);
    },
  );
});
