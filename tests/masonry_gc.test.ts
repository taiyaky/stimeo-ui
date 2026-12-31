import { runInNewContext } from "node:vm";
import { Application } from "@hotwired/stimulus";
import { afterEach, expect, it } from "vitest";
import { MasonryController } from "../src/controllers/masonry_controller";
import { disconnectAndStopApplication } from "./helpers/stimulus";
import { tick } from "./helpers/timing";

/** Uses native weak references while the shared setup pins observer callbacks. */
const NativeWeakRef = runInNewContext("WeakRef", Object.create(null)) as typeof WeakRef;
let application: Application | undefined;

afterEach(() => {
  if (application) disconnectAndStopApplication(application);
  document.body.replaceChildren();
});

function forceFullGc(): void {
  const runtime = globalThis as unknown as {
    Bun?: { gc?: (full: boolean) => void };
    gc?: () => void;
  };
  if (runtime.Bun?.gc) runtime.Bun.gc(true);
  else if (runtime.gc) runtime.gc();
  else throw new Error("This test requires explicit garbage-collection support.");
}

/** Takes a card out of a grid that stays, along with an element that never was a card. */
async function removeCard() {
  document.body.innerHTML = `
    <div data-controller="stimeo--masonry">
      <div id="card" data-stimeo--masonry-target="item">A</div>
      <div data-stimeo--masonry-target="item">B</div>
      <div id="other">C</div>
    </div>`;
  application = Application.start();
  application.register("stimeo--masonry", MasonryController);
  await tick();
  const card = document.querySelector("#card") as HTMLElement;
  const other = document.querySelector("#other") as HTMLElement;
  expect(card.hasAttribute("data-column")).toBe(true);
  card.remove();
  other.remove();
  await tick();
  expect(card.hasAttribute("data-column")).toBe(false);
  return { card: new NativeWeakRef(card), other: new NativeWeakRef(other) };
}

it("lets go of a card that left the grid", async () => {
  const removed = await removeCard();

  for (let attempt = 0; attempt < 20; attempt++) {
    await tick();
    forceFullGc();
  }

  expect(removed.other.deref()).toBeUndefined();
  expect(removed.card.deref()).toBeUndefined();
  expect(document.querySelectorAll("[data-column]")).toHaveLength(1);
});
