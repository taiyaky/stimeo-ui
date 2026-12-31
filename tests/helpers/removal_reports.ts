import { onTestFinished, vi } from "vitest";

/** Has `act` run with every event of `types` that reaches `at` told as the engine's own. */
export const asTrusted = (
  types: readonly string[],
  act: () => void,
  at: EventTarget = window,
): void => {
  const mark = (event: Event) => Object.defineProperty(event, "isTrusted", { value: true });
  for (const type of types) at.addEventListener(type, mark, { capture: true });
  act();
  for (const type of types) at.removeEventListener(type, mark, { capture: true });
};

/** Reports `field` as Chromium does when its new text is confirmed and the focus goes to `to`. */
export const reportLeaving = (field: HTMLElement, to: HTMLElement | null): void => {
  const root = field.getRootNode();
  const leave = () => {
    field.dispatchEvent(new Event("change", { bubbles: true }));
    if (to) to.focus();
    else field.blur();
  };
  // A `change` in a shadow root does not reach the window.
  asTrusted(["change", "blur", "focusout"], leave, root === document ? window : root);
};

/**
 * Has the page report, for the rest of the test, an element that has the focus as it is taken out,
 * as Chromium does: a `change` and a focus that goes nowhere, while it is still on the page.
 */
export const reportRemovals = (): void => {
  const { removeChild } = Node.prototype;
  const spy = vi.spyOn(Node.prototype, "removeChild").mockImplementation(function <T extends Node>(
    this: Node,
    child: T,
  ): T {
    const field = document.activeElement as HTMLElement | null;
    if (field && field !== document.body && child.contains(field)) reportLeaving(field, null);
    return removeChild.call(this, child) as T;
  });
  onTestFinished(() => spy.mockRestore());
};
