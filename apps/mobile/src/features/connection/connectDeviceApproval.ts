import type { AuthClientMetadata, AuthPairingLink } from "@t3tools/contracts";
import { type M, mSource, msg } from "gt-react-native";

export interface ConnectDeviceApprovalPrompt {
  readonly pairingLinkId: string;
  readonly title: string;
  readonly message: string;
}

export function describeConnectDevice(device: AuthClientMetadata | undefined, m: M): string {
  const { label, browser, os } = device ?? {};
  if (label) return label;
  if (browser && os) return m(msg`${{ browser }} on ${{ os }}`);
  return browser ?? os ?? m(msg("A new device"));
}

/** Requests waiting on approval that have not been shown yet, oldest first. */
export function connectDeviceApprovalPrompts(
  input: {
    readonly environmentLabel: string;
    readonly pairingLinks: ReadonlyArray<AuthPairingLink>;
    readonly shownIds: ReadonlySet<string>;
  },
  m: M = mSource,
): ReadonlyArray<ConnectDeviceApprovalPrompt> {
  const waiting = input.pairingLinks.flatMap((link) =>
    link.connectDeviceRequest !== undefined && !input.shownIds.has(link.id)
      ? [{ link, ...link.connectDeviceRequest }]
      : [],
  );
  return [...waiting]
    .sort(
      (left, right) =>
        left.link.createdAt.epochMilliseconds - right.link.createdAt.epochMilliseconds,
    )
    .map(({ link, verificationCode, client: device }) => ({
      pairingLinkId: link.id,
      title: m(msg("Approve this device?")),
      message: m(
        msg`${{ device: describeConnectDevice(device, m) }} wants to connect to ${{ environment: input.environmentLabel }} through ${{ product: "T3 Connect" }}. It shows code ${{ code: verificationCode }}. Approve it only if that code matches.`,
      ),
    }));
}
