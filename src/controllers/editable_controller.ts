import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { setAttributeIfChanged } from "../utils/attribute_write";
import { CompositionTracker, holdsFocus } from "../utils/composition_tracker";
import { DetachGate } from "../utils/detach_gate";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { followMorphs, isMorphing, unlessByMorph } from "../utils/morph_in_progress";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { SafeTimeout } from "../utils/safe_timeout";
import { isSameItem } from "../utils/same_item";

/** The control the value is edited in. */
type EditorInput = HTMLInputElement | HTMLTextAreaElement;

/** The editor as a morph found it, and what that morph has rendered in place so far. */
interface EditorMorph {
  readonly display: HTMLElement | null;
  /** Whether the server rendered that display again. */
  isShown: boolean;
  /** What the server rendered the draft's input from, while it stands for the same item. */
  rendered: EditorInput | null;
  /** Whether the draft's input came to stand for another item. */
  isOther: boolean;
}

/** Where the focus went that the page took out of an edit while a morph rendered. */
interface Departure {
  /** What Turbo took it from to give it back to the input, or `null` where it has not. */
  next: Element | null;
  /** What the page moved it to last, or `null` where that is nothing. */
  last: Element | null;
}

/**
 * Headless, accessible inline-editing behavior.
 *
 * Markup contract (identifier: `stimeo--editable`):
 *   <div data-controller="stimeo--editable"
 *        data-stimeo--editable-submit-on-blur-value="true">
 *     <button type="button" aria-label="Edit title"
 *             data-stimeo--editable-target="display"
 *             data-action="click->stimeo--editable#edit
 *                          keydown->stimeo--editable#onDisplayKeydown">Current title</button>
 *     <input type="text" aria-label="Title" id="post_1_title" hidden
 *            data-stimeo--editable-target="input"
 *            data-action="keydown->stimeo--editable#onKeydown" />
 *   </div>
 *
 * There is no dedicated APG pattern; this implements a display ⇄ edit toggle with
 * focus management and keyboard commit/cancel, leaning on native form-control
 * labeling (WCAG 1.3.1 / 4.1.2). The look is the consumer's CSS, keyed off
 * `data-mode`.
 *
 * Behavior provided:
 * - Activating the display element (`Enter`/`Space` via the `<button>`, or `F2`)
 *   enters edit mode, focuses the input, and selects its text.
 * - `Enter` (single-line) or `Ctrl+Enter` / `Cmd+Enter` (multiline `<textarea>`)
 *   saves; `Escape` cancels. Both return focus to the display element. Keys
 *   pressed during an IME composition act on the composition, never the edit:
 *   a conversion-cancelling `Escape` keeps editing and a conversion-confirming
 *   `Enter` never saves (lifecycle-tracked, covering events that omit
 *   `isComposing`).
 * - Losing focus while editing saves when `submitOnBlur` is true (the default),
 *   honoring wherever focus moved. The departure is watched on the controller
 *   element, so it is seen from wherever focus sat — the input, or a Save or
 *   Cancel button beside it — and no per-control wiring is required. Focus
 *   landing on another element inside this controller has not left the edit, so
 *   it commits nothing. A blur with no destination during an inner mouse press
 *   leaves the edit open for the click or a later departure from the editor.
 *   When `submitOnBlur` is false, editing is kept.
 * - `save()`, `cancel()`, and `revert()` are actions, so a pointer-only user
 *   reaches every path a keyboard user does. `revert()` restores the value from
 *   before the last save once, for a consumer whose server rejected it.
 * - Saving dispatches `stimeo--editable:change` with `{ value, previous }` only
 *   when the value actually changed; cancelling dispatches
 *   `stimeo--editable:cancel` with an empty `{}` detail.
 *
 * - A Turbo morph leaves an edit in progress as it is — the draft, the caret and the focus — while
 *   the input retains an authored `id` or `data-value`, all its present keys match, and the server
 *   renders the value it rendered before or one the user saved since. With another value, another
 *   item's elements, or an input with neither key, the edit ends: nothing is saved or reported, the
 *   display shows what the server rendered, and focus that was in the input or is nowhere moves to
 *   it. The focus a morph takes out of the input never commits the draft. Where the page moves the
 *   focus on while a morph renders, the focus stays where the page sent it, unless the morph
 *   removes that, and the draft is saved only once the morph is over and the edit would have gone
 *   on.
 *
 * The value is whatever the display element declares. A `data-value` attribute
 * holds it when the element's text is a rendering of the value rather than the
 * value itself — a formatted date, a grouped number, an icon beside a label.
 * Without that attribute the trimmed text is the value, and it must then be a
 * string the editing control accepts: `<input type="date">` keeps `2026-08-23`
 * but sanitizes `August 23, 2026` away to an empty string. Saving updates
 * whichever of the two carries the value, so a rendered display keeps its markup
 * and the consumer re-renders it from the `change` event.
 */
export class EditableController extends Controller<HTMLElement> {
  static override targets = ["display", "input"];
  static override values = {
    submitOnBlur: { type: Boolean, default: true },
  };
  static actions = ["cancel", "edit", "onDisplayKeydown", "onKeydown", "revert", "save"] as const;
  static events = ["cancel", "change"] as const;

  declare readonly displayTargets: HTMLElement[];
  declare readonly inputTargets: EditorInput[];

  declare submitOnBlurValue: boolean;

  /** The value captured when edit mode began, used to detect real changes. */
  #previousValue = "";

  /**
   * The value the last save replaced, or `null` when there is nothing to undo.
   * Cleared on connect: a value from before a page restore is unrecoverable, so
   * `revert()` must not resurrect one.
   */
  #revertValue: string | null = null;

  /**
   * Owns IME lifecycle state for the edit surface, so a keydown that belongs to
   * a composition (cancel or confirm) is never treated as an edit command.
   */
  readonly #composition = new CompositionTracker();

  /**
   * Owns the `hidden` written on both elements, so one that departs gets its own back. It lasts
   * across a morph: an input that is hidden for a moment loses the focus and the caret.
   */
  readonly #hidden = new AttributeLease<HTMLElement>("hidden", this);

  /** The display and the input the mode shows and hides, and the earlier ones still held. */
  readonly #displays = new HeldTarget(
    this,
    "display",
    () => this.displayTargets,
    (display) => this.#hidden.return(display),
  );
  readonly #inputs = new HeldTarget(
    this,
    "input",
    () => this.inputTargets,
    (input) => this.#hidden.return(input),
  );

  /** The input that holds the draft of the edit in progress. */
  #drafting: EditorInput | null = null;

  /** Whether the user took the focus out of that input. */
  #released = false;

  /** The input that left the page with the focus the draft's input took over. */
  #departed: EditorInput | null = null;

  /**
   * The departure the draft's input reported, and where the focus went, until its `focusout`
   * reaches the root. An input the page takes away in between reports that to nobody here.
   */
  #departure: { input: Node; next: EventTarget | null } | null = null;

  /** Looks at a departure again once the listeners of the page have answered it. */
  readonly #settling = new SafeTimeout();

  /** Whether `connect()` has run and `disconnect()` has not since. */
  #connected = false;

  /** Whether the user is editing; `data-mode` and both `hidden` follow from it. */
  #isEditing = false;

  /** The value the server last rendered into each display element. */
  readonly #served = new WeakMap<HTMLElement, string>();

  /** The values the user saved and the server has not rendered yet, the oldest first. */
  #saved: string[] = [];

  /** The morph that is rendering the editor, until its outcome is judged. */
  #morph: EditorMorph | null = null;

  /** The focus that left the edit while a morph rendered, until the edit is judged. */
  #left: Departure | null = null;

  /** Tells an editor that only moved within the page, which goes on with its edit. */
  readonly #gate = new DetachGate();

  /** Shows the mode once on what a morph rendered, also where the morph moved the editor. */
  readonly #morphs = new MorphRenderWatcher(() => this.#followMorph(), { acrossMoves: true });

  /** The primary mouse press that began inside the active editor. */
  #editorPress: number | null = null;

  /** A blur without a destination while an inner press was in progress. */
  #deferredBlur = false;

  /**
   * Watches focus leaving the editor from wherever it currently sits.
   *
   * `focusout` bubbles where `blur` does not, so one listener on the root sees
   * every departure — including one from a Save or Cancel button the consumer
   * placed beside the input. Binding the input alone would make the promise
   * "saves wherever focus moved" true only for focus that leaves the input
   * itself, and tabbing straight past an inner button would strand the editor
   * open.
   */
  readonly #onFocusOut = (event: FocusEvent): void => {
    this.#departure = null;
    // Entering edit mode hides the display element, and hiding the element that
    // holds focus reports a departure with nowhere to go. That hand-off is the
    // edit starting, not the user leaving it, and the input is focused moments
    // later in the same task. The display is hidden for the whole edit, so while
    // the page keeps `[hidden]` at `display: none` it cannot be the source of a
    // real departure from one.
    const from = event.target;
    if (from instanceof Node && this.#display?.contains(from)) return;
    // Focus reaching another element inside this controller has not left the
    // edit. Without this the commit would beat an inner button's own click —
    // and a Cancel button would save what it promises to discard.
    unlessByMorph(event, () => this.#leave(event.relatedTarget));
  };

  /**
   * Hears the draft's input lose the focus, ahead of the listeners below the window: one of the
   * page's may put another input in its place, and its `focusout` then never reaches the root.
   *
   * An engine reports a removal while the input is still on the page. One that is already gone was
   * taken away by a listener of the page that heard the user leave it first, so the focus the
   * next input has taken over by then goes on to where the user sent it.
   *
   * The path names the input where the window's own target would be the host of a shadow root.
   */
  readonly #onBlur = (event: FocusEvent): void => {
    const input = event.composedPath()[0];
    const next = event.relatedTarget;
    if (!(input instanceof Node) || (input !== this.#drafting && input !== this.#departed)) return;
    if (!input.isConnected) {
      this.#released = true;
      if (input === this.#departed) {
        if (next instanceof Element) (next as HTMLElement).focus();
        else this.#drafting?.blur();
        // That can end the edit, and a listener of the page can start another.
        if (this.#departed !== input) return;
        this.#departed = null;
      }
      this.#leave(next);
      return;
    }
    this.#departure = { input, next };
    this.#settling.set(() => this.#settleDeparture(), 0);
    queueMicrotask(() => {
      const draft = this.#drafting;
      if (draft?.isConnected) this.#released = !holdsFocus(draft);
    });
  };

  /**
   * Ends the edit as the focus leaves for `next`, unless that is inside this controller.
   * @stimeoRuntimeOnly `submitOnBlur` decides whether this one departure commits the edit.
   */
  #leave(next: EventTarget | null): void {
    if (next instanceof Node && this.element.contains(next)) return;
    if (!this.submitOnBlurValue) return;
    if (next === null && this.#editorPress !== null) {
      this.#deferredBlur = true;
      return;
    }
    this.#saveAsLeft();
  }

  /**
   * Saves the edit that the focus has left. While a morph renders, whether the draft is still the
   * same item's is known only once it is over, so the edit that goes on is saved then. A focus that
   * Turbo has given back to the input meanwhile, or that is nowhere, goes to {@link #successor}.
   */
  #saveAsLeft(): void {
    if (!this.#morph && !isMorphing()) {
      this.#commit(null);
      return;
    }
    // An edit that has ended has nothing to save, and a morph is judged once it is over. The input
    // is hidden at once, before Turbo can give the focus back to it.
    if (!this.#isEditing) {
      this.#inputs.show((input) => this.#hidden.write(input, ""));
      return;
    }
    this.#left = { next: null, last: null };
    queueMicrotask(() => {
      if (this.#morph) this.#followMorph();
      if (!this.#left) return;
      const successor = this.#successor;
      this.#left = null;
      const { activeElement: active } = this.element.ownerDocument;
      const isAway = active && active !== this.#input && active.localName !== "body";
      if (successor && !isAway) successor.focus({ preventScroll: true });
      else this.#input?.blur();
      if (!this.element.isConnected) return;
      // The display is hidden for as long as the edit goes on, and takes no focus until its end.
      this.#commit(successor === this.#display ? { preventScroll: true } : null);
    });
  }

  /**
   * What takes the focus of an edit that ends, from the input or from nowhere: the display. Where
   * the page moved the focus out of the edit while a morph rendered, that is what Turbo took it
   * from to give it back to the input, and nothing for a focus that the page took off. The display
   * takes it all the same where the morph has removed what the page moved it to.
   */
  get #successor(): HTMLElement | null {
    if (!this.#left) return this.#display;
    const { next, last } = this.#left;
    const isGone = (next ?? last)?.isConnected === false;
    return isGone ? this.#display : (next as HTMLElement | null);
  }

  /** Ends the edit the user left from an input that was taken away before its `focusout`. */
  #settleDeparture(): void {
    const departure = this.#departure;
    this.#departure = null;
    if (!departure || departure.input.isConnected) return;
    this.#released = !this.#drafting || !holdsFocus(this.#drafting);
    this.#leave(departure.next);
  }

  /**
   * Notes the editor as a morph finds it, and what the morph renders in place. An element it takes
   * out is not always reported, and never one that goes with what is around it, so {@link #goesOn}
   * compares the elements once the morph is over.
   */
  readonly #onBeforeMorph = (event: Event): void => {
    const { target } = event;
    const { newElement } = (event as CustomEvent<{ newElement?: EditorInput } | null>).detail ?? {};
    const drafting = this.#drafting;
    // A morph the page cancels here reports nothing afterwards.
    this.#morphs.schedule();
    this.#morph ??= {
      display: this.#displays.current,
      isShown: false,
      rendered: null,
      isOther: false,
    };
    if (!newElement) return;
    if (target === this.#morph.display) this.#morph.isShown = true;
    if (!drafting || target !== drafting) return;
    if (isSameItem(drafting, newElement)) this.#morph.rendered = newElement;
    else this.#morph.isOther = true;
  };

  /** A morph leaves the text the user is editing. */
  readonly #onBeforeMorphAttribute = (event: Event): void => {
    const { attributeName } = (event as CustomEvent<{ attributeName: string }>).detail;
    if (event.target !== this.#drafting || attributeName !== "value") return;
    if (this.#morph?.rendered) event.preventDefault();
  };

  /**
   * Whether the edit in progress goes on after `morph`: its input still stands for the same item,
   * and the server says nothing new about the value.
   */
  #goesOn(morph: EditorMorph): boolean {
    const [display = null] = this.displayTargets;
    const [input] = this.inputTargets;
    const value = declaredValue(display);
    const isShown = morph.isShown || display !== morph.display;
    const isExpected = !isShown || this.#expects(value, morph.display);
    if (display && isShown) {
      this.#served.set(display, value);
      this.#revertValue = null;
    }
    this.#previousValue = value;
    const isSame = input === this.#drafting && !morph.isOther;
    return isSame && isExpected && display?.id === morph.display?.id;
  }

  /**
   * Shows the mode on what the morph rendered, and ends the edit without a word where the draft
   * does not go on. A focus that is nowhere then goes to {@link #successor}, wherever it was before.
   */
  #followMorph(): void {
    const morph = this.#morph;
    const isEnding = morph !== null && !this.#goesOn(morph) && this.#isEditing;
    const active = this.element.ownerDocument.activeElement;
    if (isEnding) this.#endEdit();
    this.#morph = null;
    this.#setMode(this.#isEditing);
    const [display] = this.displayTargets;
    if (!isEnding || !display) return;
    if (this.#input) this.#input.value = declaredValue(display);
    if (!active || active.localName === "body") this.#successor?.focus({ preventScroll: true });
  }

  /**
   * Whether the server rendered `value` into `display` before, or has caught up with one the user
   * saved since. Any other value is news, after which no save is waited for.
   */
  #expects(value: string, display: HTMLElement | null): boolean {
    const at = this.#saved.indexOf(value);
    if (at === -1 && display && this.#served.get(display) === value) return true;
    this.#saved.splice(0, at === -1 ? this.#saved.length : at + 1);
    return at !== -1;
  }

  /** The listeners of one connection, released together on `disconnect()`. */
  readonly #listeners = new ListenerSet();

  /** Document listeners used only while an edit is active. */
  readonly #editListeners = new ListenerSet();

  /** Records where the press began, before its default action can move focus. */
  readonly #onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType !== "mouse" || !event.isPrimary || event.button !== 0) return;
    const inside = event.composedPath().includes(this.element);
    this.#editorPress = inside ? event.pointerId : null;
    if (!inside) this.#commitDeferredBlur();
  };

  /** Ends the press without racing the click of a control inside the editor. */
  readonly #onPointerEnd = (event: PointerEvent): void => {
    if (event.pointerId !== this.#editorPress) return;
    // A departure this press caused is judged as part of it.
    this.#settleDeparture();
    this.#editorPress = null;
    if (event.type === "pointerup" && !event.composedPath().includes(this.element)) {
      this.#commitDeferredBlur();
    }
  };

  /** Resolves a deferred blur when focus reaches a definite destination. */
  readonly #onFocusIn = (event: FocusEvent): void => {
    const [target] = event.composedPath();
    if (target === this.#drafting) this.#released = false;
    if (event.composedPath().includes(this.element)) this.#deferredBlur = false;
    else this.#commitDeferredBlur();
    if (this.#left && target !== this.#drafting) this.#left.last = target as Element;
  };

  /**
   * Commits an unresolved blur once a later interaction leaves the editor.
   * @stimeoRuntimeOnly Reads the current blur policy at the departure.
   */
  #commitDeferredBlur(): void {
    if (!this.#deferredBlur) return;
    this.#deferredBlur = false;
    if (this.submitOnBlurValue) this.#saveAsLeft();
  }

  /**
   * Ends the edit: releases its listeners and clears any unresolved press. A morph that kept the
   * draft until now leaves the server's text in its input.
   */
  #endEdit(): void {
    const rendered = this.#morph?.rendered;
    if (this.#drafting && rendered) {
      this.#drafting.defaultValue = rendered.defaultValue;
      this.#drafting.value = rendered.value;
    }
    this.#isEditing = false;
    this.#drafting = null;
    this.#editListeners.dispose();
    this.#settling.clearAll();
    this.#departed = null;
    this.#departure = null;
    this.#editorPress = null;
    this.#deferredBlur = false;
  }

  /**
   * Establishes the initial display mode (display shown, input hidden). An editor that moved
   * within the page keeps the edit in progress.
   */
  override connect(): void {
    followMorphs();
    this.#gate.cancel();
    this.#connected = true;
    this.#displays.connect();
    this.#inputs.connect();
    // The tracker is idempotent, so observing here and in the target callback
    // keeps IME tracking correct whichever of the two the framework runs first.
    const input = this.#inputs.current;
    if (input) this.#composition.observe(input);
    this.#listeners.add(this.element, "focusout", this.#onFocusOut);
    this.#listeners.add(this.element, "focusin", ({ target, relatedTarget }) => {
      // Also of an edit that has ended since.
      if (this.#left && target === this.#input) this.#left.next = relatedTarget as Element | null;
    });
    this.#listeners.add(this.element, "turbo:before-morph-element", this.#onBeforeMorph);
    this.#listeners.add(this.element, "turbo:before-morph-attribute", this.#onBeforeMorphAttribute);
    this.#morphs.observe(this.element);
    this.#revertValue = null;
    this.#setMode(this.#isEditing);
  }

  /**
   * Releases the composition and focus listeners so nothing outlives the element. The edit ends
   * with them once the editor turns out not to be moving.
   */
  override disconnect(): void {
    this.#connected = false;
    this.#composition.disconnect();
    this.#listeners.dispose();
    this.#morphs.disconnect();
    this.#settling.clearAll();
    this.#gate.disconnected(this, () => {
      this.#endEdit();
      this.#morph = null;
      this.#saved = [];
    });
  }

  /** Tracks an input added initially or after connect (e.g. a Turbo swap). */
  inputTargetConnected(input: EditorInput): void {
    this.#composition.observe(input);
    this.#applyMode();
  }

  /**
   * Removes the departing input's composition listeners, gives one that no longer
   * resolves its own `hidden` back, even after `disconnect()`, and while connected
   * re-derives the visibility of the input that stays.
   */
  inputTargetDisconnected(input: EditorInput): void {
    this.#composition.unobserve(input);
    this.#inputs.depart(input);
    if (this.#connected) this.#applyMode();
  }

  /** Re-hides or re-shows a display element that arrived after the mode was set. */
  displayTargetConnected(display: HTMLElement): void {
    if (!this.#served.has(display)) this.#served.set(display, declaredValue(display));
    this.#applyMode();
  }

  /**
   * Gives a display element that no longer resolves its own `hidden` back, even after
   * `disconnect()`, and while connected re-hides or re-shows the one that stays.
   */
  displayTargetDisconnected(display: HTMLElement): void {
    this.#displays.depart(display);
    if (this.#connected) this.#applyMode();
  }

  /** Enters edit mode: seeds the input from the declared value, focuses, selects. */
  edit(): void {
    const display = this.#display;
    const input = this.#input;
    if (!this.#connected || this.#isEditing || !input || !display) return;
    this.#previousValue = declaredValue(display);
    input.value = this.#previousValue;
    this.#drafting = input;
    this.#left = null;
    const document = this.element.ownerDocument;
    this.#editListeners.add(document, "pointerdown", this.#onPointerDown, { capture: true });
    this.#editListeners.add(document, "pointerup", this.#onPointerEnd, { capture: true });
    this.#editListeners.add(document, "pointercancel", this.#onPointerEnd, { capture: true });
    this.#editListeners.add(document, "focusin", this.#onFocusIn, { capture: true });
    this.#editListeners.add(window, "blur", this.#onBlur, { capture: true });
    // A move between two elements of one shadow root is reported nowhere outside it.
    const root = this.element.getRootNode();
    if (root instanceof ShadowRoot) {
      this.#editListeners.add(root, "blur", this.#onBlur as EventListener, { capture: true });
      this.#editListeners.add(root, "focusin", this.#onFocusIn as EventListener, { capture: true });
    }
    this.#setMode(true);
    input.focus();
    input.select();
  }

  /** Commits the edit and returns focus to the display element. */
  save(): void {
    this.#commit({});
  }

  /** Discards edits, returns to display mode, and dispatches `cancel`. */
  cancel(): void {
    if (!this.#isEditing) return;
    this.#setMode(false);
    this.#display?.focus();
    this.dispatch("cancel", { detail: {} });
  }

  /**
   * Puts back the value the last save replaced — for a consumer whose server
   * rejected it. Silent by design: a `change` here would re-enter the same
   * handler that asked for the undo. One save, one undo.
   */
  revert(): void {
    if (this.#revertValue === null || this.#isEditing) return;
    this.#writeValue(this.#revertValue);
    this.#revertValue = null;
    this.#saved = [];
  }

  /** Adds `F2` as an editing entry point alongside the button's native activation. */
  onDisplayKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    if (event.key === "F2") {
      event.preventDefault();
      this.edit();
    }
  }

  /** Commits on `Enter` (or `Ctrl+Enter` when multiline) and cancels on `Escape`. */
  onKeydown(event: KeyboardEvent): void {
    // Keys fired during IME composition steer the composition (cancel a
    // conversion, confirm a candidate) and must never cancel or save the edit.
    if (this.#composition.isComposing(event)) return;
    if (event.key === "Escape") {
      // Leave a press an inner handler already owned. The repeats of a held key are
      // consumed and cancel nothing.
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (!event.repeat) this.cancel();
      return;
    }
    if (event.key === "Enter") {
      // A descendant widget that already claimed the key (a completion popup
      // confirming its candidate) must not ALSO commit the edit — composition
      // depends on this yield. Kept separate from the Escape guard above, which
      // answers a different question: who owns an Escape press.
      if (event.defaultPrevented) return;
      // A bare Enter inserts a newline in a textarea; only Ctrl+Enter (or Cmd+Enter on
      // macOS, the platform-conventional commit chord) saves there.
      if (this.#isMultiline && !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      this.#commit({});
    }
  }

  /**
   * Returns to display mode, storing the input's value and dispatching `change`
   * when it differs from where editing began.
   *
   * @param restoreFocus - How to move focus back to the display element (explicit
   *   commit), or `null` to honor the user's new focus target (blur).
   */
  #commit(restoreFocus: FocusOptions | null): void {
    // The page can save while a morph renders. What it rendered so far comes first, and ends the
    // edit where it is another item's.
    if (this.#morph) this.#followMorph();
    const input = this.#drafting ?? this.#input;
    if (!this.#isEditing || !input) return;
    // One normalization for all three consumers below, so the stored value, the
    // comparison, and the detail can never disagree about what was saved.
    const value = input.value.trim();
    const previous = this.#previousValue;
    this.#writeValue(value);
    this.#setMode(false);
    if (restoreFocus) this.#display?.focus(restoreFocus);
    if (value !== previous) {
      this.#revertValue = previous;
      this.#saved.push(value);
      this.dispatch("change", { detail: { value, previous } });
    }
  }

  /** Stores `value` wherever the display element, or an earlier one still held, declares it. */
  #writeValue(value: string): void {
    this.#displays.show((display) => {
      // Text that renders the value is the consumer's to compose; overwriting it
      // with the raw value would destroy a rendering this controller cannot rebuild.
      if (display.hasAttribute("data-value")) display.dataset.value = value;
      else display.textContent = value;
    });
  }

  /**
   * Derives both elements' visibility from the mode. An earlier element
   * that is still held reads as in display mode. The draft moves on first: hiding the input
   * that holds the focus would read as the user leaving it. As the edit ends, that input hands it
   * to {@link #successor} first. While a morph renders the editor, the pass after it does this, and
   * says first whether the draft goes on.
   */
  #applyMode(): void {
    if (this.#morph) return;
    const editing = this.#isEditing;
    this.#moveDraft();
    this.#displays.show((display, isCurrent) =>
      this.#hidden.write(display, isCurrent && editing ? "" : null),
    );
    this.#inputs.show((input, isCurrent) => {
      if (!editing && holdsFocus(input)) this.#successor?.focus({ preventScroll: true });
      // A listener of that focus move can begin an edit.
      this.#hidden.write(input, isCurrent && this.#isEditing ? null : "");
    });
  }

  /**
   * Carries the edit in progress to the input that is first now: its draft and selection, and
   * the focus when the input it was in holds it or left the page with it. Focus the user took out
   * of that input stays where it is.
   */
  #moveDraft(): void {
    const from = this.#drafting;
    const input = this.#input;
    if (!from || !input || from === input) return;
    this.#drafting = input;
    const focused = from.isConnected ? holdsFocus(from) : this.#isFocusAdrift;
    this.#hidden.write(input, null);
    input.value = from.value;
    if (focused) {
      if (!from.isConnected) this.#departed = from;
      input.focus({ preventScroll: true });
    }
    this.#released = !holdsFocus(input);
    // An input of a type without a text selection has none to read or to set.
    if (from.selectionStart !== null && input.selectionStart !== null) {
      input.setSelectionRange(
        from.selectionStart,
        from.selectionEnd,
        from.selectionDirection ?? "none",
      );
    }
  }

  /** Whether the page took the focus out of the draft's input, which left it nowhere. */
  get #isFocusAdrift(): boolean {
    const active = this.element.ownerDocument.activeElement;
    return !this.#released && !this.#departure && (!active || active.localName === "body");
  }

  /** Records the mode, then brings both elements in line with it. */
  #setMode(isEditing: boolean): void {
    if (isEditing) this.#isEditing = true;
    else this.#endEdit();
    setAttributeIfChanged(this.element, "data-mode", isEditing ? "editing" : "display");
    this.#applyMode();
  }

  /** The display element that is first, or the current one while none resolves. */
  get #display(): HTMLElement | null {
    return this.#displays.resolve();
  }

  /** The input that is first, or the current one while none resolves. */
  get #input(): EditorInput | null {
    return this.#inputs.resolve();
  }

  /** Whether the editing control is a multi-line `<textarea>`. */
  get #isMultiline(): boolean {
    return (this.#drafting ?? this.#input)?.tagName === "TEXTAREA";
  }
}

/** The value a display element declares. */
function declaredValue(display: HTMLElement | null): string {
  return (display?.dataset.value ?? display?.textContent ?? "").trim();
}
