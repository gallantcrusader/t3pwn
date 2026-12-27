import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { downloadSettingCopy } from "@t3tools/client-runtime/state/asset-downloads";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { AuthEnvironmentMaintainScope, sessionGrantsScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { sessionPermissionsUnavailableMessage } from "@t3tools/shared/authScopeOptions";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { canTurnOffDownloadApproval } from "../../state/assetDownloads.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";

import { GroupedRow } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import { Note, SettingsPage, ToggleRow } from "./controls.tsx";
import { selectOnlySettingsEnvironment } from "./EnvironmentPicker.tsx";
import { ProvidersSection, RoutesSection, ServerUpdateSection } from "./EnvironmentSections.tsx";
import { SharedThreadsSection } from "./SharedThreadsSection.tsx";
import { ConnectionEnvironmentRow, setEnvironmentPinned } from "./EnvironmentRows.tsx";
import { managedSettingReason, resolveMobileSettingsTargets } from "./scopedServerSettings.ts";

/** apps/mobile's environment detail page: connection, routes, T3 Code updates and providers. */
export function EnvironmentScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { environmentId } = useRoute().params as SettingsRoutes["Environment"];
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const sessionResult = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  const [expanded, setExpanded] = useState(false);

  if (presentation === null) {
    return (
      <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
        <SettingsPage>
          <Note>{m(msg("This environment is no longer saved on this device."))}</Note>
        </SettingsPage>
      </View>
    );
  }
  const entry = presentation.entry;
  const connected = entry.enabled && presentation.connection.phase === "connected";
  const outdated = entry.serverUpdateRequired === true;
  const failed = AsyncResult.isFailure(sessionResult);
  const session = AsyncResult.getOrElse(sessionResult, () => null);
  const allowed =
    !failed &&
    connected &&
    session?.authenticated === true &&
    sessionGrantsScope(session, AuthEnvironmentMaintainScope);
  const permissionNotice = outdated
    ? null
    : !connected
      ? m(msg("Connect this environment to manage it."))
      : allowed
        ? null
        : failed || session === null || !session.authenticated
          ? sessionPermissionsUnavailableMessage(
              {
                connected,
                failed,
                rejected: !failed && session?.authenticated === false,
              },
              m,
            )
          : m(msg("This connection does not have permission to manage the environment."));

  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Connection"))}>
        <ConnectionEnvironmentRow
          presentation={presentation}
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
          onRemoved={() => navigation.goBack()}
        />
        <ToggleRow
          title={m(msg({ context: "verb, keep the environment at the top" })`Pin`)}
          description={m(msg("Pinned environments come first in environment pickers."))}
          value={entry.pinned === true}
          onChange={(pinned) => setEnvironmentPinned(environmentId, pinned)}
        />
      </GroupedSection>
      <RoutesSection environmentId={environmentId} />
      <GroupedSection>
        <GroupedRow
          icon="person.2"
          title={m(msg("Sharing & access"))}
          subtitle={m(msg("Clients and pairing links"))}
          chevron
          onPress={() => {
            selectOnlySettingsEnvironment(environmentId);
            navigation.push("Access");
          }}
        />
      </GroupedSection>
      {connected ? <SharedThreadsSection environmentId={environmentId} /> : null}
      {outdated ? (
        <ServerUpdateSection environmentId={environmentId} connected={connected} outdated />
      ) : null}
      {permissionNotice === null ? null : <Note>{permissionNotice}</Note>}
      {presentation.serverConfig !== null && !outdated ? (
        <ServerUpdateSection environmentId={environmentId} connected={connected} outdated={false} />
      ) : null}
      {presentation.serverConfig !== null && !outdated ? (
        <ProvidersSection environmentId={environmentId} />
      ) : null}
      {connected &&
      presentation.serverConfig?.environment.capabilities.downloadApproval === true ? (
        <DownloadsSection
          environmentId={environmentId}
          environmentLabel={entry.target.label}
          serverConfig={presentation.serverConfig}
        />
      ) : null}
    </SettingsPage>
  );
}

/** Whether other devices ask before taking a file off this environment. */
function DownloadsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly serverConfig: EnvironmentServerConfig;
}) {
  const { environmentId } = props;
  const m = useMessages();
  const writable = useAtomValue(canTurnOffDownloadApproval(environmentId));
  const managed = managedSettingReason(
    resolveMobileSettingsTargets(
      [{ environmentId, label: props.environmentLabel, serverConfig: props.serverConfig }],
      null,
    ),
    ["requireDownloadApproval"],
    m,
  );
  const copy = downloadSettingCopy(props.environmentLabel, m);
  return (
    <GroupedSection
      title={m(msg("Downloads"))}
      {...(managed === undefined ? {} : { footer: managed })}
    >
      <ToggleRow
        title={copy.label}
        description={copy.description}
        value={props.serverConfig.settings.requireDownloadApproval}
        disabled={!writable}
        onChange={(requireDownloadApproval) =>
          void runAtomCommand(
            appAtomRegistry,
            serverEnvironment.updateSettings,
            { environmentId, input: { patch: { requireDownloadApproval } } },
            { reportFailure: false },
          ).then((result) => {
            if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
            alert(mNow(msg("Could not save settings")), atomCommandFailureMessage(result, mNow));
          })
        }
      />
    </GroupedSection>
  );
}
