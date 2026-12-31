import { Controller } from "@hotwired/stimulus";
import { announce, fillTemplate } from "../utils/announce";
import { uniqueId } from "../utils/aria_ids";
import { AttributeLease } from "../utils/attribute_lease";
import { DetachGate } from "../utils/detach_gate";
import { HeldTarget } from "../utils/held_target";
import { KeyedTimers } from "../utils/keyed_timers";
import { ListenerSet } from "../utils/listener_set";
import { MicrotaskCoalescer } from "../utils/microtask_coalescer";
import { MorphRenderWatcher } from "../utils/morph_render_watcher";
import { NUMBER_BOUNDS, type NumberValueConstraints } from "../utils/number_bounds";
import { NumberValueReader } from "../utils/number_value";
import { retreatFocus } from "../utils/retreat_focus";
import { SafeInterval, SafeTimeout } from "../utils/safe_timeout";
import { sharedRegistry } from "../utils/shared_registry";
import { targetSelector } from "../utils/target_selector";
import { cloneTemplateRoot } from "../utils/template_row";
import {
  type ConfirmedCableSubscription,
  createConfirmedSubscription,
  identifierOf,
  parseSubscriptionParams,
} from "./consumer";

/** A peer currently present (another client in the same room). */
interface Peer {
  name: string;
}

/**
 * Minimum ms between outgoing beacons. The steady state is the `heartbeat`
 * interval; this guard only bounds the *extra* beacons sent in response to
 * newly seen peers (see the roster-convergence note in the class doc), so a
 * burst of joiners cannot make this client flood the channel.
 */
const BEACON_THROTTLE_MS = 2000;

/** Heartbeat period used when the declared one names no interval. */
const DEFAULT_HEARTBEAT_MS = 15_000;

/** Peer expiry used when the declared one names no delay. */
const DEFAULT_TIMEOUT_MS = 40_000;

/**
 * How many connected controllers currently speak for each peer, keyed by the
 * channel identifier and the peer's own id.
 *
 * The leaving notice says that a *peer* is gone, so only the last element
 * claiming that peer may send it. The shared subscription counts the members of
 * a wire identifier, which is a different set: elements claiming other ids —
 * and the other cable controllers — ride the same wire, and letting them speak
 * for this peer would either drop a peer that is still here or keep a departed
 * one in every roster until it expires.
 */
const speakers = sharedRegistry("stimeo-ui.presence.registry.v1", () => new Map<string, number>());

/**
 * Headless **presence** — a *server-bound* behavior: online dots / a
 * "who's viewing this" stack, bound to an Action Cable channel. Like
 * `stimeo--typing-indicator`, the server stays a trivial rebroadcast channel
 * with **zero presence state**: every client heartbeats an `appear` beacon
 * (`{ id, name }`), and each client expires peers it has not heard from for
 * `timeout` ms. Leaving (`{ id, leaving: true }`) is broadcast best-effort on
 * `disconnect()` and on `pagehide` (tab close / hard navigation, where
 * `disconnect()` never runs); a lost notice is caught by the expiry. Ships in
 * the opt-in `stimeo-ui/cable` subpath (`@rails/actioncable` optional peer).
 *
 * The notice speaks for a *peer*, not for a wire subscription: on `disconnect()`
 * only the last element claiming a given `id` on a given identifier sends it, so a
 * sibling that stays mounted keeps the peer in every roster. `pagehide` takes the
 * whole page with it, so there every element sends and peers absorb the duplicates.
 *
 * Roster convergence: a late joiner would otherwise see peers only as their
 * next heartbeats arrive, so on hearing a beacon from an *unknown* peer, each
 * client re-announces itself (at most one such answer every 2s) — the
 * roster converges in one round-trip instead of one heartbeat period.
 *
 * Markup contract (identifier: `stimeo--presence`):
 *   <div id="viewers" data-controller="stimeo--presence"
 *        data-stimeo--presence-channel-value="PresenceChannel"
 *        data-stimeo--presence-params-value='{"room":"doc_7"}'
 *        data-stimeo--presence-id-value="17" data-stimeo--presence-name-value="Alice">
 *     <span data-stimeo--presence-target="count" data-other="{count} viewing"></span>
 *     <ul data-stimeo--presence-target="list"></ul>
 *     <template data-stimeo--presence-target="template">
 *       <li><span data-presence-name></span></li>
 *     </template>
 *   </div>
 *
 * Server contract (a trivial rebroadcast channel):
 *   class PresenceChannel < ApplicationCable::Channel
 *     def subscribed = stream_from "presence:#{params[:room]}"
 *     def appear(data) = ActionCable.server.broadcast("presence:#{params[:room]}",
 *       { id: data["id"], name: data["name"], leaving: data["leaving"] })
 *   end
 *
 * `join` dispatches `{ id, name }`; `leave` dispatches `{ id }`; `change` dispatches
 * `{ users }`.
 *
 * @remarks
 * Behavior only — the dot/stack look is the consumer's CSS, keyed off the
 * `data-present` / `data-present-count` hooks. The roster counts and renders
 * **other** clients (`id` ≠ own `id`); rendering is optional: given a `list` +
 * `template` pair, one clone per peer is appended (elements marked
 * `data-presence-name` receive the name; the clone root is tagged
 * `data-presence-id`), and the `count` target renders through localizable
 * `data-zero` / `data-one` / `data-other` templates (`{count}`). Richer
 * per-user rendering (avatars, links) belongs to the consumer via the `join` /
 * `leave` / `change` events or a server-rendered Turbo Stream. A `template` holds
 * one root element: the clone appended for a peer, and the node removed when the
 * peer goes, are that same element. A modal open in it closes first, and focus inside it
 * moves to the next control of the page. Roster changes reach assistive tech only when
 * the consumer opts in through `announceJoinText` / `announceLeaveText` — reading
 * out every entry and exit of a busy room is noise, so silence is the default. The `id`
 * comparison is display-level echo suppression, not authentication — identity
 * belongs to the server. Sending tracks the full subscription lifecycle (via
 * the shared confirmation-aware subscription): beacons — heartbeats, the
 * convergence answer, the leaving notice — are dropped before confirmation and
 * while the connection is down, where Action Cable would discard them anyway
 * (and a discarded beacon must not burn the convergence throttle); `connected`
 * re-fires on every reconnect and force-beacons, so the roster self-heals. A
 * refused subscription publishes the `data-presence-rejected` hook (cleared on
 * `connect()` — rejection is transient server state), mirroring
 * `data-live-counter-rejected`. Presence is transient: `connect()` clears
 * whatever a Turbo cache snapshot preserved (hooks + rendered clones), renders
 * the known-empty count (the `data-present*` hooks stay absent until the first
 * beacon), and the stream re-populates; a `count` or `list` target swapped in by a
 * Stream or a morph arrives empty and is drawn from the roster as it connects;
 * the subscription, heartbeat interval, per-peer expiry timers, and the
 * `pagehide` listener are all released on `disconnect()` (Turbo navigation
 * included).
 *
 * **A Turbo morph leaves the roster as it is**, whatever the server renders for it, since the
 * page's HTML does not decide who is there: each row stays the same element, with the focus and
 * the open modals inside it, and the hooks stay untouched given an `id` on the container. A row
 * without an `id` of its own gets one, so that no row of the server's takes its place. A move
 * within the page reopens the subscription and shows the same peers again, silently.
 *
 * The live resources follow the declaration; Values changed together move them
 * once, after the batch, and nothing moves before `connect()` or after
 * `disconnect()`. A `channel` or `params` change moves the subscription: the room
 * being left gets the leaving notice under the same rules as `disconnect()`
 * (confirmed, an own `id`, the last voice for it), and its roster, expiry timers,
 * pending beacon and announcement, throttle window and rejected hook are dropped
 * without an event, as a fresh connection would, since none of them is a fact of
 * the new room. An `id` change keeps the subscription and its roster: the old id's
 * voice is released once (the last voice leaves), the new id beacons at once —
 * which also stands in for a convergence answer still queued — and a peer already
 * listed under the new id is this client now, so it stops being counted without a
 * `leave`: it went nowhere. A `heartbeat` change re-arms the running interval,
 * counted from the change. `timeout` arms each peer's expiry when its beacon
 * arrives, so a change applies from that peer's next beacon and never moves a
 * deadline already set.
 */
export class PresenceController extends Controller<HTMLElement> {
  /** Numeric read boundaries share one reader for this controller instance. */
  readonly #numbers = new NumberValueReader();

  static override targets = ["count", "list", "template"];
  static override values = {
    channel: { type: String, default: "" },
    params: { type: String, default: "" },
    id: { type: String, default: "" },
    name: { type: String, default: "" },
    heartbeat: { type: Number, default: DEFAULT_HEARTBEAT_MS },
    timeout: { type: Number, default: DEFAULT_TIMEOUT_MS },
    announceJoinText: { type: String, default: "" },
    announceLeaveText: { type: String, default: "" },
  };

  static valueConstraints = {
    heartbeat: NUMBER_BOUNDS.positiveTimer,
    timeout: NUMBER_BOUNDS.positiveTimer,
  } satisfies NumberValueConstraints<typeof PresenceController.values>;
  static events = ["join", "leave", "change"] as const;

  declare readonly countTargets: HTMLElement[];
  declare readonly listTargets: HTMLElement[];
  declare readonly templateTargets: HTMLTemplateElement[];
  declare channelValue: string;
  declare paramsValue: string;
  declare idValue: string;
  declare nameValue: string;
  declare heartbeatValue: number;
  declare timeoutValue: number;
  declare announceJoinTextValue: string;
  declare announceLeaveTextValue: string;

  /** Delay (ms) before one roster change is sent to the shared announcer. */
  static readonly #announceDelay = 200;

  /** The element that shows the roster size, and the earlier ones still held. */
  readonly #counts = new HeldTarget(this, "count", () => this.countTargets);
  /** The container of the clones, and the earlier ones, which are emptied. */
  readonly #lists = new HeldTarget(this, "list", () => this.listTargets);
  /** The template a peer's clone is made from. */
  readonly #templates = new HeldTarget(this, "template", () => this.templateTargets);
  #subscription: ConfirmedCableSubscription | null = null;
  readonly #follow = new MicrotaskCoalescer(() => this.#followDeclaration());
  /** The identifier the resources were last built for. */
  #identifier = "";
  /** The period the running heartbeat was armed with. */
  #period = 0;
  /** Present peers keyed by id (insertion order = join order). */
  readonly #peers = new Map<string, Peer>();
  /** Each peer's auto-expiry timer, restarted by every beacon from that peer. */
  readonly #expiry = new KeyedTimers<string>();
  readonly #timers = new SafeTimeout();
  readonly #intervals = new SafeInterval();
  /** Epoch ms of the last outgoing beacon, for the convergence throttle. */
  #lastBeaconAt = 0;
  /** Pending trailing-edge convergence beacon (at most one queued). */
  #pendingBeacon: number | null = null;
  /** The one outstanding announcement, so a newer roster change supersedes it. */
  #announceId: number | null = null;
  /**
   * Whether this controller is between `connect()` and `disconnect()`. Stimulus
   * delivers every target's departure after `disconnect()` has blanked the count
   * and emptied the list, and drawing from there would overwrite what teardown left.
   */
  #connected = false;
  /** Whether this subscription has heard of anyone, and whether the server refused it. */
  #heard = false;
  #refused = false;
  /** Own the three hooks on the container. */
  readonly #presentHook = this.#lease("data-present");
  readonly #sizeHook = this.#lease("data-present-count");
  readonly #refusedHook = this.#lease("data-presence-rejected");
  readonly #morphListeners = new ListenerSet();
  /** Shows the roster again over a page rendered without it. */
  readonly #morphs = new MorphRenderWatcher(() => {
    this.#paint();
    // Turbo drops a row without asking where the server renders an `id` of the row elsewhere.
    this.#fillList();
  });
  /** Tells an in-page move, after which the same peers are still there, from a real detach. */
  readonly #gate = new DetachGate();
  /** What the last connection knew of `#identifier`, for a move to go on with. */
  #carried: ReadonlyMap<string, Peer> = new Map();
  /** Keeps the row of a present peer on the page, though the server renders the list without it. */
  readonly #onBeforeMorph = (event: Event): void => {
    const { newElement } = (event as CustomEvent<{ newElement?: Element }>).detail;
    // A morph that takes the identifier off, or the list off the controller, has done so by now,
    // and takes the rows as well.
    const row = event.target as Element;
    if (newElement || DetachGate.isDetached(this) || !this.#isRowInUse(row)) return;
    if (row.parentElement?.matches(targetSelector(this.identifier, "list"))) event.preventDefault();
  };
  /** The `pagehide` listener of one open subscription; closing it releases the listener. */
  readonly #cycleListeners = new ListenerSet();
  /** The `speakers` key this element holds, recomputed on every claim. */
  #speakerKey = "";
  /** The id that key was claimed for, which the leaving notice names. */
  #speakerId = "";

  /** Moves the subscription to the declared channel. */
  channelValueChanged(): void {
    this.#follow.schedule();
  }

  /** Moves the subscription to the identifier the parameters name. */
  paramsValueChanged(): void {
    this.#follow.schedule();
  }

  /** Moves this element's voice to the declared id. */
  idValueChanged(): void {
    this.#follow.schedule();
  }

  /** Re-arms a running heartbeat on the declared period. */
  heartbeatValueChanged(): void {
    this.#follow.schedule();
  }

  /**
   * The identifier this declaration names. `params` adds identifier parameters;
   * its `channel` key is ignored, so the element's declared channel is preserved.
   * A malformed `params` declaration falls back to no
   * parameters, so the identifier keeps naming the channel instead of the
   * subscription never being created at all.
   */
  get #descriptor(): Record<string, unknown> {
    const { channel: _declared, ...rest } = parseSubscriptionParams(this.paramsValue);
    return { channel: this.channelValue, ...rest };
  }

  /**
   * The beacon period, in ms: a finite, positive number a timer can hold. Anything
   * else names no interval — `setInterval` reads `NaN`, a negative value, `Infinity`
   * and a value past the maximum platform timer delay alike as "as often as possible", so
   * the declaration would flood the channel rather than heartbeat on it. Zero is out
   * for the same reason, which is why this bound is tighter than the non-negative one
   * a throttle or a plain delay can use. Such a declaration falls back to the default.
   */
  get #heartbeat(): number {
    return this.#safeHeartbeat;
  }

  /**
   * The silence after which a peer is dropped, in ms: a finite, positive number a
   * timer can hold. Anything else names no delay and every peer expires in the task
   * that records it, so the roster could never hold anyone. Such a declaration falls
   * back to the default.
   */
  get #timeout(): number {
    return this.#safeTimeout;
  }

  /**
   * Draws the roster into a list target, which arrives empty from a Turbo Stream
   * replacement or a morph. Stimulus runs this before `connect()` on the first mount
   * too, where the roster is still empty and clearing whatever a cache snapshot
   * preserved is what `connect()` goes on to do anyway.
   */
  listTargetConnected(): void {
    this.#drawList();
  }

  /** Draws the roster into the list target that stays when an earlier one leaves. */
  listTargetDisconnected(list: HTMLElement): void {
    this.#lists.depart(list);
    if (this.#connected) this.#drawList();
  }

  /** Paints the roster size into a count target that arrives blank, for the same reason. */
  countTargetConnected(): void {
    this.#drawCount();
  }

  /** Paints the roster size into the count target that stays when an earlier one leaves. */
  countTargetDisconnected(count: HTMLElement): void {
    this.#counts.depart(count);
    if (this.#connected) this.#drawCount();
  }

  /** Takes hold of the template a row is made from when it arrives. */
  templateTargetConnected(): void {
    this.#templates.resolve();
  }

  /** Lets go of a template that no longer resolves as the target. */
  templateTargetDisconnected(template: HTMLTemplateElement): void {
    this.#templates.depart(template);
  }

  override connect(): void {
    const from = this.#gate.pending ? this.#identifier : null;
    this.#gate.cancel();
    this.#connected = true;
    this.#counts.connect();
    this.#lists.connect();
    this.#templates.connect();
    this.#morphListeners.add(this.element, "turbo:before-morph-element", this.#onBeforeMorph);
    this.#morphs.observe(this.element);
    this.#follow.activate();
    this.#start();
    if (this.#connected && from === this.#identifier) this.#goOn(this.#carried);
  }

  override disconnect(): void {
    this.#connected = false;
    this.#follow.cancel();
    this.#morphs.disconnect();
    this.#morphListeners.dispose();
    this.#carried = new Map(this.#peers);
    this.#close();
    this.#reset();
    this.#gate.disconnected(this, () => {
      for (const hook of [this.#presentHook, this.#sizeHook, this.#refusedHook]) {
        hook.return(this.element);
      }
    });
  }

  /**
   * Shows the peers a move found on the page, which came and went nowhere. Each expires as if it
   * had just been heard of.
   *
   * @stimeoRuntimeOnly `id` leaves out this client itself and `timeout` arms the expiries.
   */
  #goOn(peers: ReadonlyMap<string, Peer>): void {
    for (const [id, peer] of peers) {
      if (id === this.idValue) continue;
      this.#heard = true;
      this.#peers.set(id, peer);
      this.#expiry.set(id, () => this.#drop(id), this.#timeout);
    }
    this.#paint();
    this.#fillList();
  }

  /** Starts a cycle from the declaration on a known-empty roster. */
  #start(): void {
    // Presence is transient: drop whatever a Turbo cache snapshot preserved
    // (hooks + rendered clones); the live stream re-populates the roster.
    // Rejection is transient server state too — the fresh subscription below
    // re-decides the hook.
    this.#reset();
    // A listener of a modal closed in a clone can turn the controller off.
    if (!this.#connected) return;
    // The roster is known-empty here, so the count target can say so right
    // away instead of sitting blank until the first roster change. The
    // data-present* hooks intentionally stay absent until the first beacon.
    this.#drawCount();
    this.#open();
  }

  /**
   * Opens the subscription, voice, heartbeat and `pagehide` listener; none without a channel.
   *
   * @stimeoRuntimeOnly `channel`, `params`, `id` and `heartbeat` name what this call opens;
   *   `name` is read by the handlers it wires.
   */
  #open(): void {
    const descriptor = this.#descriptor;
    this.#identifier = identifierOf(descriptor);
    if (!this.channelValue) return;
    this.#claimSpeaker();
    this.#subscription = createConfirmedSubscription(descriptor, {
      // The first beacon must wait for the confirmed subscription — a
      // perform() before that is silently dropped by Action Cable. Fires
      // again on every reconnect, so the roster self-heals after an outage.
      connected: () => this.#beacon(true),
      // The server refused the subscription: no beacon will ever go through,
      // and the hook lets the consumer's CSS reflect the dead stream.
      rejected: () => {
        this.#refused = true;
        this.#reflect();
      },
      received: (data: unknown) => this.#onReceived(data),
    });
    this.#armHeartbeat();
    this.#cycleListeners.add(window, "pagehide", this.#onPageHide);
  }

  /** Releases what {@link #open} acquired. */
  #close(): void {
    this.#cycleListeners.dispose();
    // Best-effort graceful leave, and only from the last element speaking for
    // this peer; a lost notice is caught by peers' expiry timers instead.
    this.#sendLeaveNotice(this.#releaseSpeaker());
    this.#subscription?.unsubscribe();
    this.#subscription = null;
    this.#intervals.clearAll();
  }

  /** Arms the heartbeat on the declared period, counted from now. */
  #armHeartbeat(): void {
    this.#intervals.clearAll();
    this.#period = this.#heartbeat;
    this.#intervals.set(() => this.#beacon(true), this.#period);
  }

  /**
   * Rebuilds what the declaration changed: a new identifier restarts the cycle,
   * otherwise only the voice or the heartbeat moves.
   *
   * @stimeoRuntimeOnly `channel`, `params`, `id` and `heartbeat` are compared with what the
   *   resources were built from.
   */
  #followDeclaration(): void {
    if (identifierOf(this.#descriptor) !== this.#identifier) {
      this.#close();
      this.#start();
    } else if (this.#subscription) {
      if (this.#heartbeat !== this.#period) this.#armHeartbeat();
      if (this.idValue !== this.#speakerId) this.#moveVoice();
    }
  }

  /**
   * Leaves as the old id and beacons as the new one, on the same subscription.
   *
   * @stimeoRuntimeOnly `id` names the voice this call moves and `name` the beacon it sends.
   */
  #moveVoice(): void {
    this.#sendLeaveNotice(this.#releaseSpeaker());
    this.#claimSpeaker();
    this.#forget(this.#speakerId);
    this.#timers.clear(this.#pendingBeacon ?? -1);
    this.#pendingBeacon = null;
    this.#beacon(true);
  }

  /**
   * Registers this element as one of the voices for its peer, so a sibling on the
   * same channel claiming the same `id` keeps the peer present until they all go.
   * Whether the peer is worth announcing at all is {@link #sendLeaveNotice}'s
   * question, so an element with no own `id` claims a voice like any other and is
   * simply never heard.
   */
  #claimSpeaker(): void {
    this.#speakerId = this.idValue;
    this.#speakerKey = `${this.#identifier}\n${this.#speakerId}`;
    speakers.set(this.#speakerKey, (speakers.get(this.#speakerKey) ?? 0) + 1);
  }

  /**
   * Gives up the claim, returning the id this element was the last voice for, else
   * `""`. The key is spent here: an element that goes on to connect without a
   * channel claims nothing, and a stale key would spend a voice its siblings own.
   */
  #releaseSpeaker(): string {
    const key = this.#speakerKey;
    const id = this.#speakerId;
    this.#speakerKey = "";
    this.#speakerId = "";
    const remaining = (speakers.get(key) ?? 1) - 1;
    if (remaining > 0) speakers.set(key, remaining);
    else speakers.delete(key);
    return remaining > 0 ? "" : id;
  }

  /**
   * Sends the best-effort leaving notice for `id` (skipped for an empty one, and
   * outside the confirmed window, where Action Cable would discard it anyway).
   */
  #sendLeaveNotice(id: string): void {
    if (!this.#subscription?.confirmed || !id) return;
    this.#subscription.perform("appear", { id, leaving: true });
  }

  /**
   * `pagehide` covers the leaves `disconnect()` cannot see: closing the tab or
   * a hard (non-Turbo) navigation destroys the page without running Stimulus
   * teardown, so this listener is the only chance to announce them. Best-effort
   * by nature (the socket may close before the frame flushes); peers' expiry
   * timers stay the safety net. If the page enters the bfcache and is restored
   * instead, the next heartbeat re-announces this client, so an over-eager
   * leave self-heals.
   */
  readonly #onPageHide = (): void => {
    this.#sendLeaveNotice(this.#speakerId);
  };

  /**
   * Broadcasts this client's beacon (skipped without an own `id`). A throttled
   * convergence answer is deferred to the trailing edge rather than dropped —
   * otherwise a peer joining right after a heartbeat would not learn about
   * this client until the next full heartbeat period.
   *
   * Gated on the confirmed subscription: before confirmation and during an
   * outage Action Cable silently discards perform(), so a beacon sent then is
   * pure waste — worse, it would burn `#lastBeaconAt` and delay the next real
   * convergence answer by up to the throttle window. The heartbeat interval
   * keeps ticking regardless; `connected` re-fires on reconfirm and
   * force-beacons immediately, so a gated tick is never missed for long.
   */
  #beacon(force: boolean): void {
    if (!this.#subscription?.confirmed || !this.idValue) return;
    const now = Date.now();
    const wait = BEACON_THROTTLE_MS - (now - this.#lastBeaconAt);
    if (!force && wait > 0) {
      if (this.#pendingBeacon === null) {
        this.#pendingBeacon = this.#timers.set(() => {
          this.#pendingBeacon = null;
          this.#beacon(true);
        }, wait);
      }
      return;
    }
    this.#lastBeaconAt = now;
    this.#subscription.perform("appear", { id: this.idValue, name: this.nameValue });
  }

  /**
   * Tracks a broadcast beacon: upserts the peer (restarting its expiry timer),
   * removes it on a `leaving` notice, and re-announces this client when the
   * peer was unknown (roster convergence — see the class doc).
   *
   * @stimeoRuntimeOnly `id` filters this client's own echo, `timeout` arms one peer's expiry,
   *   `name` answers one beacon and the texts word one announcement.
   */
  #onReceived(data: unknown): void {
    const beacon = data as { id?: unknown; name?: unknown; leaving?: unknown } | null;
    const id = beacon?.id;
    if (typeof id !== "string" || id === "" || id === this.idValue) return;

    if (beacon?.leaving === true) {
      this.#drop(id);
      return;
    }

    const name = typeof beacon?.name === "string" ? beacon.name : "";
    const existing = this.#peers.get(id);
    this.#expiry.set(id, () => this.#drop(id), this.#timeout);
    this.#peers.set(id, { name });
    this.#heard = true;

    if (existing === undefined) {
      this.#appendClone(id, name);
      this.#render();
      this.#announce(this.announceJoinTextValue, name);
      this.dispatch("join", { detail: { id, name } });
      this.#beacon(false); // answer an unknown peer so its roster converges
    } else if (existing.name !== name) {
      this.#updateClone(id, name);
      this.#render();
    }
  }

  /**
   * Removes a peer (expiry or graceful leave) and reflects the change.
   *
   * @stimeoRuntimeOnly `announceLeaveText` words the one announcement this departure makes.
   */
  #drop(id: string): void {
    const peer = this.#remove(id);
    if (peer === null) return;
    this.#render();
    this.#announce(this.announceLeaveTextValue, peer.name);
    this.dispatch("leave", { detail: { id } });
  }

  /** Drops a peer that stopped being another client, reporting no departure. */
  #forget(id: string): void {
    if (this.#remove(id)) this.#paint();
  }

  /**
   * Takes a peer off the roster and its clone off the page, once the modals open in that clone
   * have closed and focus has left it.
   *
   * @returns The peer, or `null` when it is not there, or no longer after those closed.
   */
  #remove(id: string): Peer | null {
    const peer = this.#peers.get(id);
    if (peer === undefined) return null;
    const clone = this.#cloneFor(id);
    if (clone) retreatFocus(clone, []);
    // A listener of a modal closed there can turn the controller off, which empties the roster.
    if (this.#peers.get(id) !== peer) return null;
    this.#expiry.clear(id);
    this.#peers.delete(id);
    clone?.remove();
    return peer;
  }

  /**
   * Reflects the roster onto the hooks + count target and emits `change`.
   */
  #render(): void {
    this.dispatch("change", { detail: { users: this.#paint() } });
  }

  /** Writes the roster onto the hooks + count target. */
  #paint(): Array<{ id: string; name: string }> {
    const users = [...this.#peers.entries()].map(([id, peer]) => ({ id, name: peer.name }));
    this.#reflect();
    this.#drawCount();
    return users;
  }

  /** Writes the hooks; the two of the roster wait for the first peer. */
  #reflect(): void {
    const { size } = this.#peers;
    this.#presentHook.write(this.element, this.#heard ? String(size > 0) : null);
    this.#sizeHook.write(this.element, this.#heard ? String(size) : null);
    this.#refusedHook.write(this.element, this.#refused ? "true" : null);
  }

  /** A lease that keeps its value while a morph renders the attribute as it was. */
  #lease(attribute: string): AttributeLease<HTMLElement> {
    return new AttributeLease(attribute, this);
  }

  /**
   * Hands one roster change to the page's shared announcer.
   *
   * Debounced: a burst of arrivals is one announcement, not one per peer — reading
   * out every entry and exit of a busy room is the noise the default avoids. Wording
   * comes from the consumer (`{name}` / `{count}`, where the count is the roster
   * after the change), and an undeclared template does nothing at all — not even
   * cancel an announcement already pending for the other direction.
   */
  #announce(template: string, name: string): void {
    const message = fillTemplate(template, { name, count: this.#peers.size });
    if (message.trim() === "") return;
    if (this.#announceId !== null) this.#timers.clear(this.#announceId);
    this.#announceId = this.#timers.set(() => {
      announce(message);
      this.#announceId = null;
    }, PresenceController.#announceDelay);
  }

  /**
   * Builds the count copy. Localizable through `data-zero` / `data-one` /
   * `data-other` templates on the count target (`{count}`); the bare number is
   * the fallback (copy-free, so nothing to localize by default).
   */
  #countMessage(count: number, templates: DOMStringMap): string {
    const template =
      (count === 0 ? templates.zero : count === 1 ? templates.one : templates.other) ??
      templates.other;
    return template ? fillTemplate(template, { count }) : String(count);
  }

  /**
   * Leaves the list in use with one clone per present peer, those it has as they are; an earlier
   * list has none.
   */
  #drawList(): void {
    this.#lists.show((list) => this.#clearLists([list]));
    this.#fillList();
  }

  /** Appends the clones the list in use lacks. */
  #fillList(): void {
    const clones = this.#lists.resolve()?.querySelectorAll("[data-presence-id]") ?? [];
    const drawn = new Set(Array.from(clones, (clone) => clone.getAttribute("data-presence-id")));
    for (const [id, peer] of this.#peers) if (!drawn.has(id)) this.#appendClone(id, peer.name);
  }

  /**
   * Removes the clones of no present peer from every one of `lists`. While connected, each closes
   * the modals open in it and hands focus on first; a teardown leaves that to the modals' own.
   */
  #clearLists(lists: readonly HTMLElement[]): void {
    for (const list of lists) {
      for (const child of list.querySelectorAll<HTMLElement>("[data-presence-id]")) {
        if (this.#isRowInUse(child)) continue;
        if (this.#connected) retreatFocus(child, []);
        child.remove();
      }
    }
  }

  /** Whether `node` is the clone that shows a present peer in the list in use. */
  #isRowInUse(row: Element): boolean {
    const id = row.getAttribute("data-presence-id");
    return id !== null && this.#peers.has(id) && this.#cloneFor(id) === row;
  }

  /** Writes the roster size into every count held, each in its own wording. */
  #drawCount(): void {
    this.#counts.show((count) => {
      count.textContent = this.#countMessage(this.#peers.size, count.dataset);
    });
  }

  /** Appends one template clone for a newly present peer (list + template only). */
  #appendClone(id: string, name: string): void {
    const list = this.#lists.resolve();
    const template = this.#templates.resolve();
    const root = list && template && cloneTemplateRoot(template);
    if (!root) return;
    root.setAttribute("data-presence-id", id);
    // A row without an id could stand in for one the server renders.
    root.id ||= uniqueId(this.identifier);
    this.#fillName(root, name);
    list.appendChild(root);
  }

  #updateClone(id: string, name: string): void {
    const root = this.#cloneFor(id);
    if (root) this.#fillName(root, name);
  }

  #cloneFor(id: string): HTMLElement | null {
    const clones = this.#lists.resolve()?.querySelectorAll<HTMLElement>("[data-presence-id]") ?? [];
    // Attribute selectors cannot escape arbitrary ids reliably; match manually.
    for (const child of clones) {
      if (child.getAttribute("data-presence-id") === id) return child;
    }
    return null;
  }

  /** Writes the peer's name into the clone's `data-presence-name` slots. */
  #fillName(root: Element, name: string): void {
    const slots = root.querySelectorAll("[data-presence-name]");
    for (const slot of slots) slot.textContent = name;
    if (slots.length === 0 && root.hasAttribute("data-presence-name")) {
      root.textContent = name;
    }
  }

  /** Clears the transient roster state (every cycle's start + disconnect teardown). */
  #reset(): void {
    this.#timers.clearAll();
    this.#expiry.clearAll();
    this.#pendingBeacon = null;
    this.#announceId = null;
    this.#peers.clear();
    this.#lastBeaconAt = 0;
    this.#heard = false;
    this.#refused = false;
    this.#reflect();
    for (const count of this.countTargets) count.textContent = "";
    this.#clearLists(this.listTargets);
  }
  /** Current `heartbeat` declaration resolved against its numeric contract. */
  get #safeHeartbeat(): number {
    return this.#numbers.read(
      this,
      "heartbeat",
      this.heartbeatValue,
      PresenceController.values.heartbeat.default,
      PresenceController.valueConstraints.heartbeat,
    );
  }

  /** Current `timeout` declaration resolved against its numeric contract. */
  get #safeTimeout(): number {
    return this.#numbers.read(
      this,
      "timeout",
      this.timeoutValue,
      PresenceController.values.timeout.default,
      PresenceController.valueConstraints.timeout,
    );
  }
}
