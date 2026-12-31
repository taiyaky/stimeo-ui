import type { LeaseHost } from "../../src/utils/element_morphs";

/** Stands for the controller a lease writes for, connected until the test has it leave. */
export interface LeaseHostStub extends LeaseHost {
  leave(): void;
}

/** A connected controller of that identifier, as far as its application answers a lease about it. */
export function leaseHost(identifier = "stimeo--host"): LeaseHostStub {
  let isConnected = true;
  let element: Element | undefined;
  const host: LeaseHostStub = {
    application: {
      getControllerForElementAndIdentifier: (...asked: unknown[]) =>
        isConnected && asked[0] === host.element && asked[1] === identifier ? host : null,
    } as unknown as LeaseHost["application"],
    // Made when it is asked for, so that a test without a DOM can construct a lease.
    get element() {
      element ??= document.createElement("div");
      return element;
    },
    identifier,
    leave: () => {
      isConnected = false;
    },
  };
  return host;
}

/** One that has left the page, whose writes no morph keeps. */
export function formerHost(identifier?: string): LeaseHost {
  const host = leaseHost(identifier);
  host.leave();
  return host;
}
