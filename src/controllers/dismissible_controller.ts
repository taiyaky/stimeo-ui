import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { removeDismissed, words } from "../utils/dismissed_items";
import { holdsEscapeLayer } from "../utils/escape_layer";
import { HeldTarget } from "../utils/held_target";
import { ListenerSet } from "../utils/listener_set";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { retreatFocus, whileLeaving } from "../utils/retreat_focus";

/**
 * Headless "dismissible" behavior for banners, notices, and inline alerts.
 *
 * Markup contract (identifier: `stimeo--dismissible`):
 *   <div data-controller="stimeo--dismissible"
 *        data-stimeo--dismissible-mode-value="remove">
 *     <div id="saved-notice" data-stimeo--dismissible-target="root" role="status">
 *       <p>Saved.</p>
 *       <button type="button" aria-label="Close"
 *               data-action="click->stimeo--dismissible#dismiss">×</button>
 *     </div>
 *   </div>
 *
 * A general utility with no dedicated APG pattern. Its accessibility job is to
 * keep focus from being orphaned: if focus is inside the element being removed,
 * it is moved to a safe place first so the close button vanishing never strands
 * the user (WCAG 2.4.3).
 *
 * `dismiss` dispatches `{ mode: "remove" | "hide" }`.
 *
 * @remarks
 * Behavior only — the consumer owns any exit transition (use `hide` mode, which
 * adds `hidden`, and animate off `data-state`) and any semantics like
 * `role="alert"`. Focus retreats to, in order: the `fallback` target → the next
 * focusable element after the root → the previous one → `document.body` as a
 * last resort (weak focus; prefer providing a `fallback`). Automatic destinations
 * use a native radio group's checked Tab stop, or its first eligible member going
 * forward and its last going backward when none is checked.
 *
 * A dismissal acts once, on the root present then. A root that arrives later — in
 * one task, or after an earlier one leaves in a later task — is open: it gets
 * `data-state="open"` when it carries no `data-state`, silently. A root that stops
 * resolving as the target while it stays on the page gets its authored `data-state`
 * and `hidden` back, including after a dismissal and on a restored copy. Later page
 * writes stay. Moving a root within its scope or detaching its whole host keeps the
 * current state for the next connection.
 *
 * A Turbo morph preserves a dismissal when the root has the same words and retains an authored
 * `id` or `data-value`. Every present key must match. A non-GET form submission lets the notice
 * appear again. In `hide` mode a change to the server's `hidden` attribute also resets the
 * dismissal.
 */
export class DismissibleController extends Controller<HTMLElement> {
  static override targets = ["root", "fallback"];
  static override values = {
    mode: { type: String, default: "remove" },
    closeOnEscape: { type: Boolean, default: false },
  };
  static actions = ["dismiss"] as const;
  static events = ["dismiss"] as const;

  declare readonly rootTargets: HTMLElement[];
  declare readonly fallbackTargets: HTMLElement[];

  declare modeValue: string;
  declare closeOnEscapeValue: boolean;

  /** Owns each root's state writes, returning its authored value when it leaves the scope. */
  readonly #state = new AttributeLease<HTMLElement>("data-state", this);
  /** Owns the hidden attribute a hide dismissal lends to its root. */
  readonly #hidden = new AttributeLease<HTMLElement>("hidden", this);
  /** The root a dismissal takes away, and the earlier ones still held. */
  readonly #roots = new HeldTarget(
    this,
    "root",
    () => this.rootTargets,
    (root) => this.#returnRoot(root),
  );
  /** The element focus goes to from a dismissed root. */
  readonly #fallbacks = new HeldTarget(this, "fallback", () => this.fallbackTargets);
  /** Whether `connect()` has run for this connection; target callbacks arrive outside it too. */
  #connected = false;
  /** The Escape listener, held while connected with `closeOnEscape` on. */
  readonly #escapeListeners = new ListenerSet();
  /** The words of the root hidden last; `null` once it is a new notice, and before. */
  #dismissed: string | null = null;
  /** Whether a form was sent since then, whose answer can have the same words. */
  #isSent = false;
  /** Whether the server has rendered the root again since that form. */
  #isAnswered = false;
  /** Holds the listeners that tell of a form and of its answer, from connect to disconnect. */
  readonly #listeners = new ListenerSet();
  /**
   * Settles once on what a morph brought, one that moves the element included. A move alone, and
   * a `data-turbo-permanent` element carried to the next page, render nothing.
   */
  readonly #morphs = new MorphRenderWatcher(() => this.#settle(), { acrossMoves: true });

  override connect(): void {
    this.#roots.connect();
    this.#fallbacks.connect();
    const root = this.#root;
    // Both reads take over what a copy of the page Turbo restores carries.
    const state = this.#state.written(root);
    if (this.#hidden.written(root) === "" && state === "closing") this.#dismissed ??= words(root);
    this.#establishOpen(root);
    this.#syncEscapeListener();
    this.#listeners.add(document, "turbo:submit-end", this.#onSubmitEnd);
    this.#listeners.add(this.element, "turbo:morph-element", this.#onMorph);
    this.#morphs.observe(this.element);
    this.#connected = true;
  }

  override disconnect(): void {
    this.#connected = false;
    this.#escapeListeners.dispose();
    this.#listeners.dispose();
    this.#morphs.disconnect();
    if (this.element.isConnected && !this.scope.containsElement(this.element)) {
      this.#returnRoot(this.element);
    }
  }

  /**
   * Takes hold of a root that arrives, writes the `open` default onto one that is the first
   * after connect, and gives the controller element, the root while there was none, its own
   * `data-state` back.
   */
  rootTargetConnected(root: HTMLElement): void {
    const first = this.#roots.resolve();
    if (!this.#connected) return;
    if (!this.rootTargets.includes(this.element)) this.#returnRoot(this.element);
    if (root === first) this.#establishOpen(root);
  }

  /**
   * Gives a root that stays on the page outside the target set its own attributes back — after
   * `disconnect()` too, since dropping the identifier leaves the element on the page — and,
   * while connected, writes the `open` default onto the root left.
   */
  rootTargetDisconnected(root: HTMLElement): void {
    this.#roots.depart(root);
    if (!this.#connected) return;
    const first = this.#roots.resolve();
    if (first) this.#establishOpen(first);
  }

  /** Takes hold of the element focus goes to from a dismissed root when it arrives. */
  fallbackTargetConnected(): void {
    this.#fallbacks.resolve();
  }

  /** Lets go of a fallback that no longer resolves as the target. */
  fallbackTargetDisconnected(fallback: HTMLElement): void {
    this.#fallbacks.depart(fallback);
  }

  /** Keeps the Escape listener aligned with a live `closeOnEscape` Value. */
  closeOnEscapeValueChanged(): void {
    this.#syncEscapeListener();
  }

  /** Dismisses the element. Bound via `data-action` (click on the close button). */
  dismiss(): void {
    this.#performDismiss();
  }

  /**
   * Dismisses on Escape when `closeOnEscape` is set and focus is inside. The repeats of a
   * held key are consumed and dismiss nothing.
   */
  readonly #onKeydown = (event: KeyboardEvent): void => {
    // A press during IME composition cancels the conversion (e.g. in a text
    // field inside this element), never the element itself.
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (!this.closeOnEscapeValue) return;
    const active = document.activeElement;
    if (!active || !this.element.contains(active)) return;
    // A layer open inside is what this press closes.
    if (holdsEscapeLayer(this.element)) return;
    event.preventDefault();
    if (!event.repeat) this.#performDismiss();
  };

  /** Releases the Escape listener, and holds it again while `closeOnEscape` is on. */
  #syncEscapeListener(): void {
    this.#escapeListeners.dispose();
    if (this.closeOnEscapeValue) {
      this.#escapeListeners.add(this.element, "keydown", this.#onKeydown);
    }
  }

  /** Notes a form sent other than with `GET`, which Turbo reports before it renders the answer. */
  readonly #onSubmitEnd = (event: Event): void => {
    const { detail } = event as CustomEvent<{ formSubmission?: { isSafe: boolean } } | null>;
    if (!detail?.formSubmission?.isSafe) this.#isSent = true;
  };

  /** Notes that the server rendered the root again, rather than something in it or beside it. */
  readonly #onMorph = ({ target }: Event): void => {
    if (target === this.#root) this.#isAnswered = this.#isSent;
  };

  /**
   * Shows a hidden root again, silently, where the server now renders another notice or another
   * `hidden` on it, and gives one without a state the `open` default.
   */
  #settle(): void {
    const root = this.#root;
    const isNew =
      this.#isAnswered ||
      this.#hidden.displaced(root) ||
      this.#hidden.isOther(root) ||
      words(root) !== this.#dismissed;
    if (this.#dismissed !== null && isNew) {
      this.#dismissed = null;
      this.#returnRoot(root);
    }
    this.#establishOpen(root);
  }

  /** Writes `data-state="open"` onto `root` when it carries no `data-state`. */
  #establishOpen(root: HTMLElement): void {
    if (!root.hasAttribute("data-state")) this.#state.write(root, "open");
  }

  /** Returns this root's leased state and visibility while preserving later page writes. */
  #returnRoot(root: HTMLElement): void {
    this.#state.return(root);
    this.#hidden.return(root);
  }

  /** The element to dismiss: the explicit `root` target, or the host element. */
  get #root(): HTMLElement {
    return this.#roots.resolve() ?? this.element;
  }

  /** @stimeoRuntimeOnly `mode` decides how this one dismissal takes the element away. */
  #performDismiss(): void {
    const root = this.#root;
    const mode = this.modeValue === "hide" ? "hide" : "remove";

    const shown = root.isConnected && !root.hidden;
    retreatFocus(root, this.#fallbacks.resolve());
    // A listener of a modal closed there, or of the focus move, can dismiss it itself.
    if (shown && (!root.isConnected || root.hidden)) return;
    this.#state.write(root, "closing");
    // Dispatch before removal so a listener on the (about-to-leave) element still
    // runs; `dispatch` fires synchronously on `this.element`.
    whileLeaving([root], () => this.dispatch("dismiss", { detail: { mode } }));

    if (mode === "hide") {
      this.#dismissed = words(root);
      this.#isSent = this.#isAnswered = false;
      this.#hidden.write(root, "");
    } else {
      removeDismissed(root);
    }
  }
}
