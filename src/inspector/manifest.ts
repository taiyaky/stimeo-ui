import { cableControllers } from "../cable";
import { stimeoControllers } from "../index";
import { positioningControllers } from "../positioning";
import type { NumberBounds } from "../utils/number_bounds";
import { a11yRules } from "./a11y_rules";
import { actionParamRules } from "./action_param_rules";
import { cardinalityRules } from "./cardinality_rules";
import { companionRules } from "./companion_rules";
import { compositionRules, eventConflictRules } from "./composition_rules";
import { forbiddenAriaRules } from "./forbidden_aria_rules";
import { hostRules } from "./host_rules";
import { keyboardRules } from "./keyboard_rules";
import { managedAriaRules } from "./managed_aria_rules";
import { structureRules } from "./structure_rules";
import { targetDeclarationRules } from "./target_declaration_rules";
import type { ControllerManifest, Manifest } from "./types";
import { valueConstraintRules, valueSyntaxConstraintRules } from "./value_constraint_rules";
import { valueRelationRules } from "./value_relation_rules";

/**
 * Current manifest *format* version, stamped onto every generated manifest as
 * `schemaVersion`. Readers accept a manifest by its shape rather than this
 * number; it records the format revision. Bump it when a newer engine would
 * refuse a manifest of the earlier shape (a field added to the required
 * arrays), when an older engine reading a newer manifest could report what the
 * newer contract does not — another severity, or a finding a new field
 * excludes — or when renaming or removing a field stops an older engine from
 * running one of its checks on a newer manifest. An optional field an older
 * engine skips, losing only the new check, keeps the version.
 */
export const SCHEMA_VERSION = 17;

/**
 * Minimal structural view of a Stimulus controller class, exposing only the
 * static metadata the Inspector reflects. Reading these requires no
 * instantiation and no DOM.
 */
interface ReflectableController {
  readonly valueConstraints?: Readonly<Record<string, NumberBounds>>;
  readonly targets?: readonly string[];
  readonly values?: Readonly<Record<string, unknown>>;
  readonly actions?: readonly string[];
  readonly events?: readonly string[];
}

/**
 * Builds the Inspector manifest by reflecting over the registered controllers.
 *
 * Reflected data (`targets`, `values`, `actions`, `events`) is read from each
 * class's `static targets` / `static values` / `static actions` /
 * `static events`; structure data (`requiredTargets`) and accessibility data
 * (`a11y`) come from the hand-written {@link structureRules} / {@link a11yRules}.
 * Keeping the sources separate means the reflected names always track the
 * controllers, while required-ness and ARIA contracts stay explicit, reviewable
 * decisions.
 *
 * The core controllers and the opt-in {@link positioningControllers} and
 * {@link cableControllers} are reflected, so `stimeo check` recognizes every
 * controller shipped through those entrypoints. Reflecting positioning imports
 * `@floating-ui/dom` here, but only at **build time** for manifest generation —
 * `manifest.ts` is not a shipped browser artifact. The core entrypoint
 * (`dist/index.js` / `import "stimeo-ui"`) requires only
 * `@hotwired/stimulus`. The opt-in `stimeo-ui/positioning` subpath uses
 * `@floating-ui/dom`.
 *
 * @param packageVersion - The `stimeo-ui` version to stamp onto the manifest
 *   so consumers can confirm it matches their installed package.
 */
export function buildManifest(packageVersion: string): Manifest {
  const controllers: Record<string, ControllerManifest> = {};

  const allControllers = {
    ...stimeoControllers,
    ...positioningControllers,
    ...cableControllers,
  };
  const allStructureRules = {
    ...structureRules,
  };
  const allA11yRules = {
    ...a11yRules,
  };
  const allManagedAriaRules = {
    ...managedAriaRules,
  };
  const allActionParamRules = {
    ...actionParamRules,
  };
  const allHostRules = {
    ...hostRules,
  };
  for (const [identifier, ctor] of Object.entries(allControllers)) {
    const reflect = ctor as unknown as ReflectableController;
    const rule = allStructureRules[identifier];

    controllers[identifier] = {
      targets: [...(reflect.targets ?? [])],
      values: Object.keys(reflect.values ?? {}),
      valueConstraints: [
        ...(valueConstraintRules[identifier] ?? []),
        ...Object.entries(reflect.valueConstraints ?? {}).map(([value, bounds]) => ({
          ...bounds,
          finite: !bounds.allowInfinity,
          value,
          type: "number" as const,
          suggestion: `Set ${value} to ${describeNumberBounds(bounds)}.`,
        })),
      ],
      valueSyntaxConstraints: [...(valueSyntaxConstraintRules[identifier] ?? [])],
      valueRelations: [...(valueRelationRules[identifier] ?? [])],
      actionParams: [...(allActionParamRules[identifier] ?? [])],
      actions: [...(reflect.actions ?? [])],
      events: [...(reflect.events ?? [])],
      requiredTargets: [...(rule?.requiredTargets ?? [])],
      conditionalTargets: [...(rule?.conditionalTargets ?? [])],
      templateRoots: [...(rule?.templateRoots ?? [])],
      requiredActions: [...(rule?.requiredActions ?? [])],
      actionCompletion: [...(rule?.actionCompletion ?? [])],
      expectedActions: [...(rule?.expectedActions ?? [])],
      a11y: [...(allA11yRules[identifier] ?? [])],
      keyboard: [...(keyboardRules[identifier] ?? [])],
      hosts: [...(allHostRules[identifier] ?? [])],
      managedAria: [...(allManagedAriaRules[identifier] ?? [])],
      compositions: [...(compositionRules[identifier] ?? [])],
      eventConflicts: [...(eventConflictRules[identifier] ?? [])],
      companions: [...(companionRules[identifier] ?? [])],
      targetDeclarations: [...(targetDeclarationRules[identifier] ?? [])],
      cardinality: [...(cardinalityRules[identifier] ?? [])],
      forbiddenAria: [...(forbiddenAriaRules[identifier] ?? [])],
    };
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    packageVersion,
    controllers,
  };
}

/** Words the numeric domain reflected from the controller's runtime contract. */
function describeNumberBounds(bounds: NumberBounds): string {
  const parts = ["a finite number"];
  if (bounds.exclusiveMin !== undefined) parts.push(`greater than ${bounds.exclusiveMin}`);
  if (bounds.min !== undefined) parts.push(`at least ${bounds.min}`);
  if (bounds.max !== undefined) parts.push(`at most ${bounds.max}`);
  if (bounds.integer) parts.push("with no fractional part");
  if (bounds.allowedValues) parts.push(`among ${bounds.allowedValues.join(", ")}`);
  if (bounds.allowInfinity) parts.push(`or ${bounds.allowInfinity} infinity`);
  return parts.join(" ");
}
