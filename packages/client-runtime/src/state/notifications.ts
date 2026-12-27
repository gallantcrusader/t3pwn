import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createNotificationsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    channels: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:notifications:channels",
      tag: WS_METHODS.notificationChannelsList,
      staleTimeMs: 0,
      idleTtlMs: 30_000,
    }),
    events: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:notifications:events",
      tag: WS_METHODS.notificationEventsList,
      staleTimeMs: 0,
      idleTtlMs: 15_000,
    }),
    deliveries: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:notifications:deliveries",
      tag: WS_METHODS.notificationDeliveriesList,
      staleTimeMs: 0,
      idleTtlMs: 15_000,
    }),
    upsertChannel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:notifications:upsert-channel",
      tag: WS_METHODS.notificationChannelsUpsert,
    }),
    deleteChannel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:notifications:delete-channel",
      tag: WS_METHODS.notificationChannelsDelete,
    }),
    testChannel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:notifications:test-channel",
      tag: WS_METHODS.notificationChannelsTest,
    }),
    resendDelivery: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:notifications:resend-delivery",
      tag: WS_METHODS.notificationDeliveriesResend,
    }),
  };
}
