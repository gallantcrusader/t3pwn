import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { swarmIsWorking } from "@t3tools/client-runtime/state/swarms";
import type { SwarmSummary } from "@t3tools/contracts";
import { StackActions, useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironmentQuery } from "../../state/query";
import { swarmsList } from "../../state/swarms";
import { SettingsSection } from "../settings/components/SettingsSection";

/** A project's swarms; each opens its forum. Starting one is done from the web or desktop app. */
export function ProjectSwarms({ project }: { project: EnvironmentProject }) {
  const gt = useGT();
  const navigation = useNavigation();
  const query = useEnvironmentQuery(
    swarmsList({ environmentId: project.environmentId, input: { projectId: project.id } }),
  );
  const status = (swarm: SwarmSummary) =>
    swarm.status === "stopped"
      ? gt("Stopped", { $context: "a swarm of agents was stopped" })
      : swarmIsWorking(swarm)
        ? gt("Working", { $context: "a swarm of agents is running" })
        : gt("Idle", { $context: "a swarm of agents is not running" });
  return (
    <SettingsSection title={gt("Swarms · {project}", { project: project.title })}>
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
            <T>No swarms. Start one from the web or desktop app.</T>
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
                {gt(
                  "{status} · {members, plural, one {{members} agent} other {{members} agents}} · {posts, plural, one {{posts} post} other {{posts} posts}}",
                  { status: status(swarm), members: swarm.memberCount, posts: swarm.postCount },
                )}
              </Text>
              <Text className="font-t3-medium text-foreground" numberOfLines={2}>
                {swarm.goal}
              </Text>
            </Pressable>
          ))
        )}
        <View className="flex-row flex-wrap gap-2">
          <Button
            label={gt("Refresh")}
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
