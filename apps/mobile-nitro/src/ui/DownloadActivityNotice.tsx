import { useAtomValue } from "@effect/atom-react";
import {
  type ActiveDownload,
  activeDownloadCopy,
  downloadSettingCopy,
} from "@t3tools/client-runtime/state/asset-downloads";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../i18n/messages.ts";
import { activeAssetDownloads, canTurnOffDownloadApproval } from "../state/assetDownloads.ts";
import { environmentPresentations } from "../state/environments.ts";
import { ActivityIndicator } from "./ActivityIndicator.tsx";
import { Pressable } from "./Pressable.tsx";
import { useSafeArea } from "./safeArea.ts";
import { useTheme } from "./theme.ts";

/**
 * The newest download in progress, floating below the navigation bar: what it waits for and
 * Cancel. A row of the screen, not the native toast, which times out on Android and which any
 * other toast replaces.
 */
export function DownloadActivityNotice() {
  const entry = useAtomValue(activeAssetDownloads, (held) => held.at(-1) ?? null);
  return entry === null ? null : <ActiveDownloadNotice entry={entry} />;
}

function ActiveDownloadNotice(props: { readonly entry: ActiveDownload }) {
  const { entry } = props;
  const theme = useTheme();
  const m = useMessages();
  const insets = useSafeArea("top", "left", "right");
  const environmentLabel =
    useAtomValue(environmentPresentations.presentationAtom(entry.environmentId))?.entry.target
      .label ?? "";
  const canChangeSetting = useAtomValue(canTurnOffDownloadApproval(entry.environmentId));
  const { title, body } = activeDownloadCopy(
    entry,
    {
      environmentLabel,
      settingLabel: downloadSettingCopy(environmentLabel, m).label,
      canChangeSetting,
    },
    m,
  );
  return (
    <View
      layout={{
        position: "absolute",
        top: insets.top + 8,
        left: insets.left + 12,
        right: insets.right + 12,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingTop: 10,
        paddingBottom: 10,
        paddingLeft: 14,
        paddingRight: 10,
        borderWidth: 1,
      }}
      style={{ background: theme.sheetSolid, borderColor: theme.border, cornerRadius: 16 }}
    >
      <ActivityIndicator />
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={14} fontWeight="semibold" color={theme.foreground} numberOfLines={2}>
          {title}
        </Text>
        {body === null ? null : (
          <Text fontSize={13} lineHeight={18} color={theme.secondary} numberOfLines={0}>
            {body}
          </Text>
        )}
      </View>
      <Pressable
        onPress={entry.cancel}
        layout={{ minHeight: 36, paddingLeft: 12, paddingRight: 12, justifyContent: "center" }}
        style={{ background: theme.subtle, cornerRadius: 12 }}
      >
        <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
          {m(msg("Cancel"))}
        </Text>
      </Pressable>
    </View>
  );
}
