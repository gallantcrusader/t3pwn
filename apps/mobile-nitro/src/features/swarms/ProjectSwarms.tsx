import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { swarmStatusLabel } from "@t3tools/client-runtime/state/swarms";
import type { SwarmSummary } from "@t3tools/contracts/swarm";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, part, plural } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { swarmsList, swarmsStart } from "../../state/swarms.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { ActionRow, TextBlock } from "../settings/controls.tsx";

function swarmSummaryLine(swarm: SwarmSummary, m: MessageResolver) {
  const agents = m(
    msg`${plural({ count: swarm.memberCount }, { one: part`${{ count: swarm.memberCount }} agent`, other: part`${{ count: swarm.memberCount }} agents` })}`,
  );
  const posts = m(
    msg`${plural({ count: swarm.postCount }, { one: part`${{ count: swarm.postCount }} post`, other: part`${{ count: swarm.postCount }} posts` })}`,
  );
  return `${swarmStatusLabel(swarm, m)} · ${agents} · ${posts}`;
}

/** apps/mobile's ProjectSwarms: a project's swarms, each opening its forum, and a way to start one. */
export function ProjectSwarms({ project }: { readonly project: EnvironmentProject }) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId } = project;
  const listAtom = swarmsList({ environmentId, input: { projectId: project.id } });
  const result = useAtomValue(listAtom);
  const refresh = useAtomRefresh(listAtom);
  const canStart = useAtomValue(swarmsStart.permissionAtom(environmentId));
  const data = AsyncResult.getOrElse(result, () => null);
  return (
    <GroupedSection title={m(msg`Swarms · ${{ project: project.title }}`)}>
      {data === null ? (
        result._tag === "Failure" ? (
          <>
            <TextBlock
              tone="danger"
              lines={[m(msg("Could not load swarms. Refresh to try again."))]}
            />
            <ActionRow icon="arrow.clockwise" title={m(msg("Refresh"))} onPress={refresh} />
          </>
        ) : (
          <TextBlock lines={[m(msg("Loading swarms…"))]} />
        )
      ) : data.swarms.length === 0 ? (
        <TextBlock lines={[m(msg("No swarms yet."))]} />
      ) : (
        data.swarms.map((swarm) => (
          <GroupedRow
            key={swarm.id}
            icon="person.2"
            title={swarm.goal}
            subtitle={swarmSummaryLine(swarm, m)}
            chevron
            onPress={() => navigation.push("Swarm", { environmentId, swarmId: swarm.id })}
          />
        ))
      )}
      <ActionRow
        icon="plus"
        title={m(msg("Start swarm"))}
        disabled={!canStart}
        onPress={() => navigation.push("SwarmStart", { environmentId, projectId: project.id })}
      />
    </GroupedSection>
  );
}
