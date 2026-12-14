import { createNotificationsEnvironmentAtoms } from "@t3tools/client-runtime/state/notifications";
import { connectionAtomRuntime } from "../connection/runtime";

const atoms = createNotificationsEnvironmentAtoms(connectionAtomRuntime);

export const notificationChannels = atoms.channels;
export const notificationEvents = atoms.events;
export const notificationDeliveries = atoms.deliveries;
export const notificationChannelUpsert = atoms.upsertChannel;
export const notificationChannelDelete = atoms.deleteChannel;
export const notificationChannelTest = atoms.testChannel;
export const notificationDeliveryResend = atoms.resendDelivery;
