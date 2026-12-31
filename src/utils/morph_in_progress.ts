import { ListenerSet } from "./listener_set";
import { sharedRegistry } from "./shared_registry";

/** Whether the document's morphs are followed, and whether one is rendering now. */
interface MorphProgress {
  isFollowed: boolean;
  isMorphing: boolean;
  /** The event by which the morph under way was last told to the page. */
  told?: Event | undefined;
}

const progress = sharedRegistry(
  "stimeo-ui.morph-in-progress.registry.v1",
  (): MorphProgress => ({ isFollowed: false, isMorphing: false }),
);

/** The events by which Turbo tells the page of a morph, while it renders nothing. */
const TOLD_BY = [
  "turbo:before-morph-element",
  "turbo:before-morph-attribute",
  "turbo:morph-element",
  "turbo:morph",
] as const;

/** What takes in a text that is typed, and is new to the page until its `change`. */
const TYPED_IN = "textarea, input:not([type=checkbox], [type=radio], [type=file])";

/**
 * Whether a Turbo morph is rendering the page right now.
 *
 * A morph is one synchronous task. It begins with the first element Turbo announces; one it moves
 * ahead of that, for the `id` it keeps, goes without a word. It is said to last until the task is
 * over, so the listeners of the page that Turbo calls meanwhile are part of it, and so are the
 * components that connect right after: ask {@link unlessByMorph} whose doing an event is. The
 * component has to have called {@link followMorphs} before.
 */
export function isMorphing(): boolean {
  return progress.isMorphing;
}

/** Whether a morph is changing the page right now, and not telling a listener of it. */
const isRendering = (): boolean => progress.isMorphing && !progress.told?.eventPhase;

/**
 * Runs `act` for a `change`, a `blur` or a `focusout` that a component hears, unless a morph is
 * behind it. A call the page makes itself comes with no `event`, and always counts.
 *
 * Chromium reports all three of a field the user is in as a morph takes the field out, while it is
 * still on the page. They look like those of a user who confirms a text and leaves, and nobody has:
 * the component would save half a word, and by then the page can name the next record. Firefox and
 * WebKit report none of them.
 *
 * The page can move the focus while a morph renders, to a message that has just come for one. What
 * the user typed counts then as at any other time. Such an event is told by any of these:
 *
 * - A script dispatched it.
 * - Turbo is telling the page of the morph. It takes nothing out itself while a listener runs.
 * - The focus goes to another element, where a field that is taken out leaves it nowhere. A
 *   `change` does not say so. The `blur` that follows it does, and `act` runs then.
 * - It is the `change` of a control that has no text to confirm, such as a checkbox.
 *
 * Where the field and the focus are once the morph is over tells nothing: Turbo gives the focus
 * back to the field the page took it from, and a field that the server hides loses it and stays.
 * A `blur()` with no other destination, called as a component connects, is therefore taken for the
 * doing of the morph.
 *
 * A Turbo Stream that is no morph, and a script of the page, such as a listener of Turbo's, take a
 * field out as well. Those count here, as the native `change` of a plain field does; see
 * {@link unlessTakenOut}.
 */
export function unlessByMorph(event: Event | undefined, act: () => void): void {
  if (event && isRendering()) unlessTakenOut(event, act);
  else act();
}

/**
 * Runs `act` for a `change`, a `blur` or a `focusout` that a component hears, unless the field is
 * on its way off the page, by a morph or by any other script.
 *
 * It tells a morph by the same signs as {@link unlessByMorph}. Outside of one, and while Turbo tells
 * the page of one, whether the field stays is known once the script that moves the focus is over,
 * and `act` runs only then where the focus goes nowhere. This is for what the component does later
 * or beside the value, such as a submission it puts off or an error it shows. A value that the form
 * submits cannot wait: a page confirms a text and sends it by `field.blur(); form.requestSubmit()`.
 */
export function unlessTakenOut(event: Event, act: () => void): void {
  if (!event.isTrusted || !canBeRemoval(event)) {
    act();
    return;
  }
  const isByMorph = isRendering();
  const field = event.target as Element;
  // A listener ahead of this one can have taken it out, for a user who did leave.
  const { isConnected } = field;
  const listeners = new ListenerSet();
  let isSentOn = false;
  const onBlur = ({ relatedTarget }: Event & { relatedTarget?: EventTarget | null }) => {
    isSentOn = Boolean(relatedTarget);
    if (isSentOn) act();
  };
  // The capture phase comes before a listener of the component's own on the field.
  listeners.add(field, "blur", onBlur, { capture: true, once: true });
  // The `blur` belongs to the same step of the engine's as the `change`.
  queueMicrotask(() => {
    listeners.dispose();
    if (!isSentOn && !isByMorph && field.isConnected === isConnected) act();
  });
}

/** Whether an engine also reports `event` of a field that is being taken out. */
function canBeRemoval(event: Event): boolean {
  if (event instanceof FocusEvent) return !event.relatedTarget;
  return event.type === "change" && (event.target as Element).matches(TYPED_IN);
}

/** Has the page's morphs noticed from now on; call from `connect()`. */
export function followMorphs(): void {
  if (progress.isFollowed) return;
  progress.isFollowed = true;
  const note = (event: Event) => {
    progress.told = event;
    if (progress.isMorphing) return;
    progress.isMorphing = true;
    queueMicrotask(() => {
      progress.isMorphing = false;
      progress.told = undefined;
    });
  };
  for (const type of TOLD_BY) {
    // @stimeoListenerLifetime document The components of the page share it, and it holds only the
    // registry that says whether a morph is under way.
    document.addEventListener(type, note, { capture: true });
  }
}
