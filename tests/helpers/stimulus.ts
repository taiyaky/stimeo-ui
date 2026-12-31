import { Application, type Controller } from "@hotwired/stimulus";
import { vi } from "vitest";
import { tick } from "./timing";

/**
 * Disconnects every controller context before stopping Stimulus.
 *
 * `Application.stop()` only stops root observation and action dispatching; it
 * leaves connected contexts active. Unloading each connected identifier runs
 * the full Stimulus context teardown: the controller `disconnect()` hook plus
 * binding, value, target, and outlet observer cleanup.
 */
export const disconnectAndStopApplication = (application: Application): void => {
  const identifiers = [...new Set(application.controllers.map(({ identifier }) => identifier))];
  if (identifiers.length > 0) application.unload(identifiers);

  application.stop();
};

/**
 * Puts a deep clone of `<body>`, taken now, in the page's place, as Turbo renders a page it
 * restores from its cache: the clone carries every attribute the controllers have written,
 * and the controllers that connect to it remember nothing of the earlier instances.
 *
 * `application` is disconnected and stopped after the clone is taken, so whatever its
 * controllers do on `disconnect()` reaches the page being left only. Returns a new
 * application, started on the clone with `register` applied, once `settle` (one macrotask
 * by default; a suite on fake timers advances them instead) has let its controllers connect.
 */
export const restoreFromCache = async (
  application: Application,
  register: (restored: Application) => void,
  settle: () => Promise<unknown> = tick,
): Promise<Application> => {
  const snapshot = document.body.cloneNode(true) as HTMLElement;
  disconnectAndStopApplication(application);
  document.body.replaceWith(snapshot);
  const restored = Application.start();
  register(restored);
  await settle();
  return restored;
};

/**
 * Reconnects `controller` within one turn, as Stimulus reconnects one whose element moved
 * with `moveBefore`, which happy-dom lacks: the element stays where it is, so focus and an
 * IME composition stay with it, as `moveBefore` keeps them and `append` does not.
 *
 * The controller disconnects and lets its targets go; `during` then makes the changes the
 * move's mutation batch carries (Value attributes, targets); the controller takes in its
 * Values — those that changed, and those left at their defaults — and its targets, and
 * connects. A Value change made in `during` therefore reaches the controller before its
 * `connect()`, as it does when the batch carries it.
 */
export const reconnectKeepingFocus = (controller: Controller, during = (): void => {}): void => {
  controller.context.disconnect();
  during();
  controller.context.connect();
};

/**
 * Counts from now on how often Stimulus disconnects and connects the controllers of `type`, as
 * `[disconnects, connects]`: one of each for every time an element was taken out and put back,
 * and none for an element that stayed. The spies go with `vi.restoreAllMocks()`.
 */
export const countConnections = (type: {
  readonly prototype: Pick<Controller, "connect" | "disconnect">;
}): (() => [disconnects: number, connects: number]) => {
  const disconnect = vi.spyOn(type.prototype, "disconnect");
  const connect = vi.spyOn(type.prototype, "connect");
  return () => [disconnect.mock.calls.length, connect.mock.calls.length];
};

/**
 * Counts from now on how often `element` itself is taken out of the document's tree and put into
 * it, as `[removals, insertions]`: what {@link countConnections} is for an element without a
 * controller.
 */
export const countMoves = (element: Element): (() => [removals: number, insertions: number]) => {
  const moves: [number, number] = [0, 0];
  const observer = new MutationObserver((records) => {
    for (const { removedNodes, addedNodes } of records) {
      moves[0] += Number(Array.from(removedNodes).includes(element));
      moves[1] += Number(Array.from(addedNodes).includes(element));
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  return () => moves;
};
