import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { swarmStatusLabel } from "@t3tools/client-runtime/state/swarms";
import { StackActions, useNavigation } from "@react-navigation/native";
import { T, useGT, useMessages, plural, part } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironmentQuery } from "../../state/query";
import { swarmsList, swarmsStart } from "../../state/swarms";
import { SettingsSection } from "../settings/components/SettingsSection";

/** A project's swarms; each opens its forum. */
export function ProjectSwarms({ project }: { project: EnvironmentProject }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const query = useEnvironmentQuery(
    swarmsList({ environmentId: project.environmentId, input: { projectId: project.id } }),
  );
  const canStart = useAtomValue(swarmsStart.permissionAtom(project.environmentId));
  return (
    <SettingsSection title={gt`Swarms · ${{ project: project.title }}`}>
      <View className="gap-3 p-4">
        {query.data === null ? (
          query.error === null ? (
            <Text>
              <T>Loading swarms…</T>
            </Text>
          ) : (
            <Text className="text-danger">
              <T>Could not load swarms. Refresh to try again.</T>
            </Text>
          )
        ) : query.data.swarms.length === 0 ? (
          <Text>
            <T>No swarms yet.</T>
          </Text>
        ) : (
          query.data.swarms.map((swarm) => (
            <Pressable
              key={swarm.id}
              accessibilityRole="button"
              className="gap-1 border-b border-border pb-3 active:opacity-60"
              onPress={() =>
                navigation.dispatch(
                  StackActions.push("Swarm", {
                    environmentId: project.environmentId,
                    swarmId: swarm.id,
                  }),
                )
              }
            >
              <Text className="text-sm text-foreground-muted">
                {[
                  swarmStatusLabel(swarm, m),
                  gt`${plural({ count: swarm.memberCount }, { one: part`${{ count: swarm.memberCount }} agent`, other: part`${{ count: swarm.memberCount }} agents` })}`,
                  gt`${plural({ count: swarm.postCount }, { one: part`${{ count: swarm.postCount }} post`, other: part`${{ count: swarm.postCount }} posts` })}`,
                ].join(" · ")}
              </Text>
              <Text className="font-t3-medium text-foreground" numberOfLines={2}>
                {swarm.goal}
              </Text>
            </Pressable>
          ))
        )}
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt`Start swarm`}
            size="compact"
            disabled={!canStart}
            onPress={() =>
              navigation.dispatch(
                StackActions.push("SwarmStart", {
                  environmentId: project.environmentId,
                  projectId: project.id,
                }),
              )
            }
          />
          <Button
            label={gt`Refresh`}
            tone="text"
            size="compact"
            onPress={query.refresh}
            disabled={query.isPending}
          />
        </View>
      </View>
    </SettingsSection>
  );
}
