import { Controller } from "@hotwired/stimulus";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { projectedFieldName } from "../utils/form_data_projection";
import { ListenerSet } from "../utils/listener_set";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { unlessTakenOut } from "../utils/morph_in_progress";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { SafeTimeout } from "../utils/safe_timeout";
import { sharedRegistry } from "../utils/shared_registry";
import { SubmissionOwner } from "../utils/submission_owner";

type VisitDecision =
  { readonly kind: "block" } | { readonly kind: "confirm"; readonly message: string } | null;

interface VisitParticipant {
  readonly form: HTMLFormElement;
  readonly evaluate: (event: Event) => VisitDecision;
}

interface SubmitAttempt {
  readonly event: Event;
  snapshot: Snapshot;
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** What each field of the form reads, in the order the form lists them. */
type Snapshot = ReadonlyMap<Field, string>;

/** A morph of the page, from its first element until the form has settled. */
interface Redraw {
  /** What the fields read before it. */
  readonly before: Snapshot;
  /**
   * The fields that may not have stood as in `before`: those the page moved in the task of the
   * morph, and those outside the form that the morph can have moved before it told of itself.
   */
  readonly unsure: Set<Field>;
  /** What the server rendered in a field. */
  readonly offered: Map<Field, string>;
  /** The field of the page that each field the server rendered is for. */
  readonly rendered: Map<Field, Field>;
  /** The fields the server rendered, in its order, by the root of each piece of its HTML. */
  readonly served: Map<Node, readonly Field[]>;
  /** The elements it wrote. */
  readonly drawn: Set<EventTarget | null>;
  /** The element it told of first, where it can have just put that in its place. */
  readonly moved: Node | undefined;
}

const isField = (value: unknown): value is Field =>
  value instanceof HTMLInputElement ||
  value instanceof HTMLTextAreaElement ||
  value instanceof HTMLSelectElement;

/** The field that `node` is, and those in it. */
const fieldsIn = (node: Node): Field[] => {
  const inside =
    "querySelectorAll" in node
      ? (node as ParentNode).querySelectorAll("input, textarea, select")
      : [];
  return [node, ...inside].filter(isField);
};

/** Whether focus is in a later one of the elements beside `element`. */
const isAheadOfFocus = (element: Element): boolean => {
  const { activeElement } = document;
  return (
    activeElement !== null &&
    element.parentNode?.contains(activeElement) === true &&
    element.compareDocumentPosition(activeElement) === Node.DOCUMENT_POSITION_FOLLOWING
  );
};

/** Whether one of `elements` holds `field`. */
const isInside = (field: Field, elements: ReadonlySet<EventTarget | null>): boolean => {
  let parent = field.parentElement;
  while (parent && !elements.has(parent)) parent = parent.parentElement;
  return parent !== null;
};

/** `fields` with the ones that `order` lists in its order, in the places those take up. */
const arrange = (fields: readonly Field[], order: Iterable<Field | undefined>): Field[] => {
  const own = new Set<Field | undefined>(fields);
  const listed = new Set([...order].filter((field) => own.has(field)));
  const turns = listed.values();
  return fields.map((field) => (listed.has(field) ? (turns.next().value as Field) : field));
};

const isSameOrder = (one: readonly Field[], other: readonly Field[]): boolean =>
  one.every((field, index) => field === other[index]);

/**
 * Cuts `orders`, which list the same fields, wherever the fields ahead are the same in all of them.
 * A list whose rows only change places among themselves is a part of its own.
 */
const partsOf = (orders: readonly (readonly Field[])[]): Field[][][] => {
  const parts: Field[][][] = [];
  /** How many of the orders have listed each field that some have not yet. */
  const open = new Map<Field, number>();
  let start = 0;
  orders[0]?.forEach((_, index) => {
    for (const order of orders) {
      const field = order[index] as Field;
      const count = (open.get(field) ?? 0) + 1;
      if (count === orders.length) open.delete(field);
      else open.set(field, count);
    }
    if (open.size > 0) return;
    parts.push(orders.map((order) => order.slice(start, index + 1)));
    start = index + 1;
  });
  return parts;
};

const isCheckable = (field: Field): field is HTMLInputElement =>
  field instanceof HTMLInputElement && (field.type === "checkbox" || field.type === "radio");

const idOf = (field: Field): string => field.id;

/** The field that each thing `tell` says of a field tells: none where it says it of several. */
const toldBy = (
  tell: (field: Field) => string,
  fields: readonly Field[],
): Map<string, Field | undefined> => {
  const told = new Map<string, Field | undefined>([["", undefined]]);
  for (const field of fields) told.set(tell(field), told.has(tell(field)) ? undefined : field);
  return told;
};

/**
 * `saved`, where a field whose place a copy has taken goes on as the copy: the one with its `id`,
 * or, where that tells none, the one in which `read` finds the same.
 */
const renewed = (saved: Snapshot, present: Snapshot, read: (field: Field) => string): Snapshot => {
  const gone = [...saved.keys()].filter((field) => !present.has(field));
  const added = [...present.keys()].filter((field) => !saved.has(field));
  const copies = new Map<Field, Field>();
  const paired = new Set<Field>();
  const isAlone = (field: Field) => !paired.has(field);
  for (const tell of [idOf, read]) {
    const told = toldBy(tell, added.filter(isAlone));
    for (const [key, field] of toldBy(tell, gone.filter(isAlone))) {
      const copy = told.get(key);
      if (!field || !copy) continue;
      copies.set(field, copy);
      paired.add(field).add(copy);
    }
  }
  return new Map([...saved].map(([field, value]) => [copies.get(field) ?? field, value]));
};

/** Whether two snapshots list the same values in the same order, whichever fields hold them. */
const isSame = (one: Snapshot, other: Snapshot): boolean =>
  [...one.values()].join("\n") === [...other.values()].join("\n");

/** The registration surface shared by every entry copy. */
interface VisitCoordinator {
  add(participant: VisitParticipant): void;
  remove(participant: VisitParticipant): boolean;
}

/** The coordinator of each document, dropped once its last participant leaves. */
const visitCoordinators = sharedRegistry(
  "stimeo-ui.dirty-form.registry.v1",
  () => new WeakMap<Document, VisitCoordinator>(),
);

/**
 * Coordinates native Turbo confirmations for every dirty form in one document.
 *
 * The weak document registry owns no dirty baseline or durable form state. Each
 * controller remains the source of truth for its own state and unregisters on
 * disconnect; the shared coordinator only gives one navigation event a single,
 * deterministic decision point.
 */
class TurboVisitCoordinator {
  readonly #document: Document;
  readonly #participants = new Set<VisitParticipant>();

  readonly #onBeforeVisit = (event: Event): void => {
    let blocked = event.defaultPrevented;
    let message: string | undefined;

    // Every eligible form gets its public guard event before a native prompt.
    // A later consumer can therefore block the visit without an earlier form
    // opening a redundant confirm first.
    for (const participant of this.#participantsInDomOrder()) {
      if (!participant.form.isConnected) continue;
      const decision = participant.evaluate(event);
      blocked ||= event.defaultPrevented;
      if (decision === null) continue;
      if (decision.kind === "block") {
        blocked = true;
      } else {
        message ??= decision.message;
      }
    }

    if (blocked) {
      event.preventDefault();
      return;
    }
    if (message === undefined) return;
    if (!this.#document.defaultView?.confirm(message)) event.preventDefault();
  };

  constructor(document: Document) {
    this.#document = document;
  }

  /**
   * Adds a participant, and the document's visit listener with the first one.
   *
   * @stimeoListenerLifetime shared one listener per document serves every participant;
   *   `remove` takes it away with the last one.
   */
  add(participant: VisitParticipant): void {
    if (this.#participants.size === 0) {
      this.#document.addEventListener("turbo:before-visit", this.#onBeforeVisit);
    }
    this.#participants.add(participant);
  }

  /** Removes a participant and reports whether the coordinator became empty. */
  remove(participant: VisitParticipant): boolean {
    this.#participants.delete(participant);
    if (this.#participants.size > 0) return false;
    this.#document.removeEventListener("turbo:before-visit", this.#onBeforeVisit);
    return true;
  }

  #participantsInDomOrder(): VisitParticipant[] {
    return Array.from(this.#participants)
      .filter(
        (participant) =>
          participant.form.isConnected && participant.form.ownerDocument === this.#document,
      )
      .sort((left, right) => {
        const position = left.form.compareDocumentPosition(right.form);
        return (
          Number(Boolean(position & Node.DOCUMENT_POSITION_PRECEDING)) -
          Number(Boolean(position & Node.DOCUMENT_POSITION_FOLLOWING))
        );
      });
  }
}

function registerVisitParticipant(document: Document, participant: VisitParticipant): () => void {
  const coordinator = visitCoordinators.get(document) ?? new TurboVisitCoordinator(document);
  visitCoordinators.set(document, coordinator);
  coordinator.add(participant);

  return () => {
    if (coordinator.remove(participant)) visitCoordinators.delete(document);
  };
}

/**
 * Headless "unsaved changes" guard for a form (no dedicated APG pattern; supports
 * WCAG 2.2 error-prevention 3.3.4 / 3.3.6 by preventing accidental data loss).
 *
 * Markup contract (identifier: `stimeo--dirty-form`):
 *   <form id="article" data-controller="stimeo--dirty-form">
 *     …fields…
 *   </form>
 *
 * Snapshots the form's field values on connect, marks the form `data-dirty` once a
 * value changes, and — while dirty — guards both a full unload (`beforeunload`) and
 * a Turbo visit (`turbo:before-visit`). On a Turbo visit it dispatches a cancelable
 * `guard` event for each eligible form; if a consumer cancels one (or any form uses
 * `confirmBridge`) the visit is blocked, otherwise the document falls back to one
 * native `confirm(message)`, using the first eligible form in live DOM order. While a
 * submit is in flight the guard is suppressed until another edit occurs (so a
 * legitimate submit never prompts); the browser's `formdata` event captures the exact
 * revision Turbo materializes, and a successful `turbo:submit-end` accepts only that
 * revision, preserving any later edits as dirty. Only the latest start dispatched on this
 * form or on an element whose nearest form it is (so not from a nested form) owns
 * completion; an end must come from that same element with the same token, consumed
 * once. Missing or null tokens pair synthetic events from that element, separately from
 * named submissions.
 * A matched result other than `success: true` re-arms the guard;
 * `markClean` clears it manually (e.g. after a custom save), while `acceptRestore`
 * adopts a restored draft only while no user edit is already dirty.
 *
 * `dirty` dispatches `{ dirty }`; `guard` dispatches `{ event }`.
 *
 * @remarks
 * Behavior only — it renders no confirmation UI (pair with `stimeo--confirm`) and
 * does not persist input (pair with `stimeo--persist`). The dirty baseline is read from the
 * DOM on `connect()` (no module-scope state) — which also clears a stale
 * `data-dirty` left in a Turbo cache snapshot, since the restored values are the
 * new baseline — `beforeunload` is wired only while dirty, and every listener is
 * removed on `disconnect()` (Turbo navigation included) so a stale guard never
 * outlives the form.
 *
 * **A Turbo morph puts the server's values into the fields**, and with them goes what the user
 * typed: what the server rendered in a field is its new baseline, and the form is clean again once
 * no field holds an edit any more. A field keeps its edit, and its baseline, where the morph does
 * not reach it: a Stream redraws another part of the form, or the page keeps the morph off it. The
 * order the user gave the fields is an edit as well, where a component keeps it over the server's
 * older one. A dirty form keeps its `data-dirty` marker across the morph when it retains an
 * authored `id` or `data-value` and every present key matches.
 */
export class DirtyFormController extends Controller<HTMLFormElement> {
  static override values = {
    message: { type: String, default: "You have unsaved changes that will be lost." },
    confirmBridge: { type: Boolean, default: false },
  };
  static actions = ["markClean", "acceptRestore", "refresh"] as const;
  static events = ["dirty", "guard"] as const;

  declare messageValue: string;
  declare confirmBridgeValue: boolean;

  #baseline: Snapshot = new Map();
  #dirty = false;
  readonly #timeouts = new SafeTimeout();
  readonly #listeners = new ListenerSet();
  /** The page-leave prompt, held while the form is dirty. */
  readonly #unloadListeners = new ListenerSet();
  readonly #submission = new SubmissionOwner();
  /** Whether the active submission still represents the form's current values. */
  #submitting = false;
  #submitAttempt: SubmitAttempt | null = null;
  #submittedBaseline: Snapshot | null = null;
  #unregisterVisit: (() => void) | null = null;
  readonly #mark = new AttributeLease<HTMLFormElement>("data-dirty", this);

  /** The morph under way, or `null`. */
  #redraw: Redraw | null = null;

  /** The fields of the form, as it was read last or as the last task but this one left it. */
  #known: readonly Field[] = [];

  /** Follows the fields between morphs, and holds what the task under way did to them. */
  readonly #changes = new MutationObserver(() => {
    if (this.#redraw === null) this.#known = this.#fields();
  });

  readonly #morphs = new MorphRenderWatcher(() => {
    this.#reflect();
    this.#answered.schedule();
  });
  // The components around the fields write them in the pass after a morph, or in one that pass
  // asks for. The form reads its fields after both, whichever controller connected first.
  readonly #answered = new MicrotaskCoalescer(() => this.#settled.schedule());
  readonly #settled = new MicrotaskCoalescer(() => this.#settle());

  readonly #onBeforeMorph = (event: Event): void => {
    this.#redraw ??= {
      ...this.#standing(event),
      offered: new Map(),
      rendered: new Map(),
      served: new Map(),
      drawn: new Set(),
    };
    const { offered, rendered, served } = this.#redraw;
    const { target } = event;
    const { newElement } = (event as CustomEvent<{ newElement?: Element }>).detail;
    // Read now, since a component can put the server's rows into the order the user gave them.
    const root = newElement?.getRootNode();
    if (root && !served.has(root)) served.set(root, fieldsIn(root));
    // Read now, since the morph takes the options it adds out of the server's list.
    if (isField(target) && isField(newElement)) {
      offered.set(target, this.#read(newElement));
      rendered.set(newElement, target);
    }
    this.#morphs.schedule();
  };

  readonly #onMorphed = ({ target }: Event): void => {
    this.#redraw?.drawn.add(target);
  };

  readonly #onFieldChange = (event: Event): void => {
    // A component answers the morph; the user acts once it is over.
    if (this.#redraw !== null) return;
    if (this.#submitting) {
      // An edit after submission belongs to a new unsaved revision. Keep the
      // submitted snapshot for submit-end, but stop suppressing navigation now.
      // Chromium also reports the field the user is in as it is taken out, which is no edit.
      unlessTakenOut(event, () => {
        this.#submitting = false;
      });
    }
    this.#evaluate();
  };

  readonly #onSubmit = (event: Event): void => {
    const attempt: SubmitAttempt = { event, snapshot: this.#snapshot() };
    this.#submitAttempt = attempt;
    this.#submitting = true;
    // Native navigation runs before the next task. If it does not navigate and
    // Turbo never claims the attempt, the form must not remain suppressed.
    this.#timeouts.set(() => {
      if (this.#submitAttempt !== attempt) return;
      this.#submitting = false;
    }, 0);
  };

  readonly #onFormData = (): void => {
    if (this.#submitAttempt === null) return;
    // Turbo constructs FormData after target-level submit consumers have run.
    // Capturing here reflects exactly that revision, even when an asynchronous
    // confirmation delays turbo:submit-start and the user edits in the meantime.
    this.#submitAttempt.snapshot = this.#snapshot();
  };

  readonly #onSubmitStart = (event: Event): void => {
    if (!this.#ownsSource(event.target)) return;
    this.#submission.begin(event);
    this.#submittedBaseline = this.#submitAttempt?.snapshot ?? this.#snapshot();
    this.#submitAttempt = null;
    this.#submitting = isSame(this.#snapshot(), this.#submittedBaseline);
  };

  readonly #onSubmitEnd = (event: Event): void => {
    const success = this.#submission.resolve(event);
    if (success === null) return;
    const submittedBaseline = this.#submittedBaseline;
    this.#submitting = false;
    this.#submittedBaseline = null;
    if (!success || submittedBaseline === null) return;
    // The server accepts only the submitted revision; later edits remain unsaved.
    this.#baseline = submittedBaseline;
    this.#evaluate();
  };

  readonly #onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (!this.#dirty || this.#guardSuppressed()) return;
    event.preventDefault();
    // Legacy requirement: a non-empty returnValue triggers the native prompt.
    event.returnValue = this.messageValue;
  };

  override connect(): void {
    this.#baseline = this.#snapshot();
    this.#redraw = null;
    // Re-baselining means the restored values ARE the clean state, so a hook a
    // snapshot preserved mid-edit must not linger: the guard would not fire, but
    // consumer CSS would keep claiming "unsaved".
    this.#mark.write(this.element, null);
    this.#answered.activate();
    this.#settled.activate();
    this.#morphs.observe(this.element);
    this.#changes.observe(this.element, { childList: true, subtree: true });
    // Around the form, since a field can belong to it from outside, and ahead of the components
    // that answer the start of a morph: a portal then brings the fields it sent out home.
    for (const start of ["turbo:before-frame-morph", "turbo:before-morph-element"]) {
      this.#listeners.add(window, start, this.#onBeforeMorph, { capture: true });
    }
    this.#listeners.add(this.element.ownerDocument, "turbo:morph-element", this.#onMorphed);
    this.#listeners.add(this.element, "input", this.#onFieldChange);
    this.#listeners.add(this.element, "change", this.#onFieldChange);
    this.#listeners.add(this.element, "submit", this.#onSubmit);
    this.#listeners.add(this.element, "formdata", this.#onFormData);
    this.#listeners.add(this.element, "turbo:submit-start", this.#onSubmitStart);
    this.#listeners.add(this.element, "turbo:submit-end", this.#onSubmitEnd);
    // A second connect with no disconnect between leaves one participant, not two.
    this.#unregisterVisit?.();
    this.#unregisterVisit = registerVisitParticipant(this.element.ownerDocument, {
      form: this.element,
      evaluate: (event) => this.#evaluateVisit(event),
    });
    // Last, since a listener of its report can turn the controller off.
    this.#setDirty(false);
  }

  override disconnect(): void {
    this.#morphs.disconnect();
    this.#changes.disconnect();
    this.#answered.cancel();
    this.#settled.cancel();
    if (this.element.isConnected && DetachGate.isDetached(this)) this.#mark.return(this.element);
    this.#listeners.dispose();
    this.#unregisterVisit?.();
    this.#unregisterVisit = null;
    this.#unbindBeforeUnload();
    this.#resetSubmission();
  }

  /** Rechecks the order and values after a component reports an edit in this form. */
  refresh(event: Event): void {
    if (this.#redraw !== null || !this.#ownsSource(event.target)) return;
    const current = this.#snapshot();
    const sent = this.#submitAttempt?.snapshot ?? this.#submittedBaseline;
    if (sent !== null && !isSame(current, sent)) this.#submitting = false;
    this.#evaluate(current);
  }

  /** Re-baselines to the current values and clears the dirty state (e.g. after a save). */
  markClean(): void {
    this.#baseline = this.#snapshot();
    this.#setDirty(false);
  }

  /** Adopts restored values without erasing an already-dirty user revision. */
  acceptRestore(): void {
    if (this.#dirty) return;
    this.markClean();
  }

  /** Recomputes dirty against the baseline and flips state when it changes. */
  #evaluate(current = this.#snapshot()): void {
    this.#setDirty(!isSame(current, this.#baseline));
  }

  #setDirty(dirty: boolean): void {
    if (dirty === this.#dirty) return;
    this.#dirty = dirty;
    this.#reflect();
    if (dirty) this.#bindBeforeUnload();
    else this.#unbindBeforeUnload();
    this.dispatch("dirty", { detail: { dirty } });
  }

  #reflect(): void {
    this.#mark.write(this.element, this.#dirty ? "true" : null);
  }

  /** Takes over what the server saved, and is clean again once no edit outlasted the morph. */
  #settle(): void {
    const redraw = this.#redraw;
    this.#redraw = null;
    if (redraw === null) return;
    const { moved, drawn, unsure } = redraw;
    // A morph that moves an element writes those beside it too. The page moved one written alone.
    const isBeside = (node: Node) => node !== moved && drawn.has(node);
    if (moved && ![...(moved.parentNode?.childNodes ?? [])].some(isBeside)) {
      for (const field of fieldsIn(moved)) unsure.add(field);
    }
    this.#baseline = this.#redrawn(this.#baseline, redraw);
    if (this.#submittedBaseline !== null) {
      this.#submittedBaseline = this.#redrawn(this.#submittedBaseline, redraw);
    }
    if (this.#dirty) this.#evaluate();
  }

  /**
   * What the `earlier` saved is after a morph. A field the morph wrote is saved as the server
   * rendered it, or as its component made of that. The others keep what was saved, and the places
   * they had.
   */
  #redrawn(earlier: Snapshot, redraw: Redraw): Snapshot {
    const { before, offered, drawn } = redraw;
    const saved = renewed(earlier, before, (field) => this.#read(field));
    const now = this.#snapshot();
    const isKept = (field: Field) => before.has(field) && !drawn.has(field);
    const kept = [...now.keys()].filter(isKept);
    // The server's form has the fields it has, unless a part of the page's own is still in it.
    const isWhole = drawn.has(this.element) && kept.length === 0;
    const places = [...saved].filter(([field]) =>
      now.has(field) ? isKept(field) : !before.has(field) && !isWhole,
    );
    const next = new Map<Field, string>();
    for (const [field, value] of now) {
      if (isKept(field)) {
        const place = places.shift();
        if (place) next.set(...place);
        continue;
      }
      // A component put the user's edit back over what the server rendered.
      const isEdit = this.#dirty && value === before.get(field) && value !== saved.get(field);
      next.set(field, (isEdit && offered.get(field)) || value);
    }
    for (const place of places) next.set(...place);
    const order = this.#savedOrder(saved, now, redraw);
    const fields = arrange([...next.keys()], order);
    return new Map(fields.map((field) => [field, next.get(field) as string]));
  }

  /**
   * The order the `saved` fields have after a morph. Each part of the form goes by its own fields,
   * so that news of one list says nothing of another. A part that shows the order it was saved in,
   * or the server's, is saved in that one. A part the user has not sorted is saved as the page
   * shows it: the server has moved its fields, or a component has. One the user has sorted is saved
   * in the server's order, whatever the page shows. Only where the page keeps the user's does it
   * stay saved in the order it was, since a component can have given it that one. A form that
   * counts nothing as unsaved gives no order to a part that has another than was saved, as it was
   * not told whose that is.
   */
  #savedOrder(saved: Snapshot, now: Snapshot, redraw: Redraw): Field[] {
    const { before, unsure, rendered, served, drawn } = redraw;
    const fields = [...saved.keys()].filter((field) => before.has(field) && now.has(field));
    // A field the morph passes over is told by its `id`. Without one, nothing tells the server's
    // place of it, and a part that has such a field counts as rendered in the order it was saved.
    const byId = toldBy(
      idOf,
      fields.filter((field) => !drawn.has(field)),
    );
    const isUntold = (field: Field) =>
      !drawn.has(field) && byId.get(field.id) !== field && isInside(field, drawn);
    let theirs = fields;
    for (const list of served.values()) {
      const order = list.map((field) => rendered.get(field) ?? byId.get(field.id));
      theirs = arrange(theirs, order);
    }
    const orders = [fields, arrange(fields, before.keys()), arrange(fields, now.keys()), theirs];
    return partsOf(orders).flatMap(([was = [], had = [], shows = [], told = []]) => {
      const renders = told.some(isUntold) ? was : told;
      if (isSameOrder(shows, was) || isSameOrder(shows, renders)) return shows;
      if (isSameOrder(had, was) && !had.some((field) => unsure.has(field))) return shows;
      if (!this.#dirty) return [];
      return isSameOrder(shows, had) ? was : renders;
    });
  }

  /** Evaluates this form for the document-level Turbo visit coordinator. */
  #evaluateVisit(event: Event): VisitDecision {
    if (!this.#dirty || this.#guardSuppressed()) return null;
    const guard = this.dispatch("guard", { detail: { event }, cancelable: true });
    if (guard.defaultPrevented) return { kind: "block" };
    // A guard consumer may have saved, submitted, or removed the form synchronously.
    if (!this.element.isConnected || !this.#dirty || this.#guardSuppressed()) return null;
    if (this.confirmBridgeValue) return { kind: "block" };
    return { kind: "confirm", message: this.messageValue };
  }

  #bindBeforeUnload(): void {
    this.#unloadListeners.add(window, "beforeunload", this.#onBeforeUnload);
  }

  #unbindBeforeUnload(): void {
    this.#unloadListeners.dispose();
  }

  #guardSuppressed(): boolean {
    return (
      this.#submitting &&
      (this.#submitAttempt === null || !this.#submitAttempt.event.defaultPrevented)
    );
  }

  #resetSubmission(): void {
    this.#timeouts.clearAll();
    this.#submitting = false;
    this.#submitAttempt = null;
    this.#submittedBaseline = null;
    this.#submission.clear();
  }

  /** Whether a lifecycle event comes from this form or an element whose nearest form it is. */
  #ownsSource(target: EventTarget | null): boolean {
    return (
      target === this.element ||
      (target instanceof Element && target.closest("form") === this.element)
    );
  }

  /** The controls with a value of their own. */
  #fields(): Field[] {
    return Array.from(this.element.elements).filter(isField);
  }

  /** Reads the fields, for change detection. */
  #snapshot(): Snapshot {
    this.#known = this.#fields();
    return this.#readAll(this.#known);
  }

  #readAll(fields: readonly Field[]): Snapshot {
    return new Map(fields.map((field) => [field, this.#read(field)]));
  }

  /**
   * What the fields read as a morph starts, by the first event that tells of it. The morph of a
   * content alone can add fields before it names an element, and take out for a while the ones it
   * moves, so the fields are the ones the form had before, in the order they had. What comes in
   * unknown to it is the morph's.
   */
  #standing({ type, target }: Event): Pick<Redraw, "before" | "unsure" | "moved"> {
    const records = this.#changes.takeRecords();
    const changed = (side: "addedNodes" | "removedNodes") =>
      new Set(records.flatMap((record) => Array.from(record[side]).flatMap(fieldsIn)));
    const [added, removed] = [changed("addedNodes"), changed("removedNodes")];
    const present = new Set(this.#fields());
    const known = this.#known.filter((field) => present.has(field) || removed.has(field));
    // The observer sees nothing of a field that belongs to the form from outside it: neither that
    // it came, nor that it changed places since the form was read.
    const others = [...present].filter((field) => !added.has(field));
    const outside = others.filter((field) => !this.element.contains(field));
    // The morph of a frame is told before it moves any, and that of an element before its content.
    const isUnsure = (field: Field) =>
      type !== "turbo:before-frame-morph" && !(target as Element).contains(field);
    // What a morph has put in place by now is the element it names, as the last thing it did, and
    // ahead of one beside it that holds focus. The page moved any other, in this very task.
    const nodesOf = (record?: MutationRecord) => Array.from(record?.addedNodes ?? []);
    const byPage = records.flatMap(nodesOf);
    const isLast = nodesOf(records.at(-1)).at(-1) === target;
    const moved = isLast && isAheadOfFocus(target as Element) ? byPage.pop() : undefined;
    return {
      before: this.#readAll(arrange([...new Set([...known, ...others])], outside)),
      unsure: new Set([...outside.filter(isUnsure), ...byPage.flatMap(fieldsIn)]),
      moved,
    };
  }

  /** What a field holds, on one line. */
  #read(field: Field): string {
    const name = projectedFieldName(field.name) || field.id || "";
    if (isCheckable(field)) {
      return JSON.stringify([field.type, name, field.value, field.checked ? 1 : 0]);
    }
    // Keep multi-select values structural so option values containing commas cannot collide.
    const several = field instanceof HTMLSelectElement && field.multiple;
    const value = several
      ? Array.from(field.selectedOptions, (option) => option.value)
      : field.value;
    return JSON.stringify([field.type, name, value]);
  }
}
