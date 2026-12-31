import { vi } from "vitest";
import { cableControllers } from "../src/cable";
import { stimeoControllers } from "../src/index";
import { type BuiltHeldTarget, describeHeldTargets } from "./helpers/held_targets";

const built = vi.hoisted((): BuiltHeldTarget[] => []);

vi.mock("../src/utils/held_target", async (original) => {
  const { HeldTarget } = await original<typeof import("../src/utils/held_target")>();
  return {
    HeldTarget: class extends HeldTarget {
      constructor(...given: ConstructorParameters<typeof HeldTarget>) {
        super(...given);
        built.push({ host: given[0], name: given[1], held: this });
      }
    },
  };
});

/** What every controller does with the arrival and the departure of a target it holds. */
describeHeldTargets({ ...stimeoControllers, ...cableControllers }, built);
