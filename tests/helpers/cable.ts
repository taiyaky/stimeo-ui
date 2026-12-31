import { setCableConsumer } from "../../src/cable/consumer";

let received: (data: unknown) => void = () => {};

/** Installs a consumer whose subscription only listens; {@link says} speaks for it. */
export const listens = (): void =>
  setCableConsumer({
    subscriptions: {
      create: (_channel, mixin) => {
        received = (data) => mixin.received?.(data);
        return { perform: () => true, unsubscribe: () => {} };
      },
    },
  });

/** Broadcasts `data` on the subscription opened last. */
export const says = (data: object) => () => received(data);
