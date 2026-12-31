/*
 * The hidden form fields a widget keeps in step with the state it owns.
 *
 * A widget whose value lives in ARIA attributes submits nothing on its own, so
 * it mirrors that value into `<input type="hidden">` — one field for a single
 * value, a container of generated fields for a set. The mirror is one-way: the
 * widget's own state stays the source of truth and the field is what the form
 * reads.
 *
 * The write and the report are separate calls because they answer to different
 * rules. A mirror is refreshed on connect, after a morph, and whenever the
 * widget repairs itself — none of which a form should treat as an edit. Only
 * the user's own commit reports one, which is why `commitField` is never
 * folded into the writes.
 */

import type { HeldTarget } from "./held_target";

/** How a widget's generated fields identify themselves to the form. */
export interface GeneratedFieldOptions {
  /** The `name` every generated input submits under. */
  readonly name: string;
  /** The `form` id, for a widget that sits outside the form it submits to. */
  readonly form?: string;
}

/**
 * Mirrors one value into a hidden field.
 *
 * @returns Whether the field's value moved.
 *
 * @example
 * ```ts
 * if (writeField(this.fieldTarget, String(value)) && userDriven) {
 *   commitField(this.fieldTarget);
 * }
 * ```
 */
export function writeField(field: HTMLInputElement, value: string): boolean {
  if (field.value === value) return false;
  field.value = value;
  return true;
}

/**
 * Mirrors a set of values into `container` as generated hidden fields, in the
 * order given.
 *
 * A container that already submits exactly this set is left untouched, children
 * and all — the mirror is refreshed far more often than it moves (every connect,
 * morph and repair), and a rebuild that changes nothing is still a DOM mutation
 * a consumer's observer and a `:empty` rule can see.
 *
 * @returns Whether the submitted set moved — its values, their order, the
 *   `name`, or the `form`.
 */
export function writeFields(
  container: HTMLElement,
  values: readonly string[],
  { name, form = "" }: GeneratedFieldOptions,
): boolean {
  const current = [...container.children];
  const submits =
    current.length === values.length &&
    current.every(
      (child, index) =>
        child instanceof HTMLInputElement &&
        child.type === "hidden" &&
        child.value === values[index] &&
        child.name === name &&
        (child.getAttribute("form") ?? "") === form,
    );
  if (submits) return false;

  container.replaceChildren(
    ...values.map((value) => {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = value;
      if (form !== "") input.setAttribute("form", form);
      return input;
    }),
  );
  return true;
}

/**
 * Mirrors one value into the field of a singular target, and into every earlier field the
 * widget still holds, which submits the same value until it leaves.
 *
 * @param write - Writes one field and says whether its value moved.
 * @returns The field in use when its value moved, for {@link commitField}, else `null`.
 *
 * @example
 * ```ts
 * const field = mirrorValue(this.#fields, String(value));
 * if (field && userDriven) commitField(field);
 * ```
 */
export function mirrorValue(
  fields: HeldTarget<HTMLInputElement>,
  value: string,
  write: (field: HTMLInputElement, value: string) => boolean = writeField,
): HTMLInputElement | null {
  let moved: HTMLInputElement | null = null;
  fields.show((field, isCurrent) => {
    if (write(field, value) && isCurrent) moved = field;
  });
  return moved;
}

/**
 * Mirrors a set of values into the container of a singular target. An earlier container the
 * widget still holds is emptied, so the set is submitted once.
 *
 * @param write - Writes one container and says whether its submitted set moved.
 * @returns The container in use when its set moved, for {@link commitField}, else `null`.
 */
export function mirrorValues(
  containers: HeldTarget,
  values: readonly string[],
  options: GeneratedFieldOptions,
  write: typeof writeFields = writeFields,
): HTMLElement | null {
  let moved: HTMLElement | null = null;
  containers.show((container, isCurrent) => {
    if (write(container, isCurrent ? values : [], options) && isCurrent) moved = container;
  });
  return moved;
}

/**
 * Reports a committed value from `target` the way a native form control does:
 * one bubbling, non-cancelable `change`.
 *
 * Call it only for a move the user made. Form-level behaviors listen for this —
 * validation re-checks, auto-submit — and a mirror refreshed by a morph or a
 * repair is not something the user submitted.
 *
 * `target` is the element that carries the value: the hidden field for a single mirrored value, the
 * container for a generated set (whose inputs are retained while they already match the submitted
 * set), or a widget's own native control where that is what the form reads.
 */
export function commitField(target: HTMLElement): void {
  target.dispatchEvent(new Event("change", { bubbles: true }));
}
