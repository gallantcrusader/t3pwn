import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  NotificationChannelId,
  NotificationDeliveryId,
  NotificationChannelConfig,
} from "@t3tools/contracts/notification";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useEnvironments } from "../../state/environments";
import { useProjects } from "../../state/entities";
import {
  notificationChannelDelete,
  notificationChannelTest,
  notificationChannelUpsert,
  notificationChannels,
  notificationDeliveries,
  notificationDeliveryResend,
  notificationEvents,
} from "../../state/notifications";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { WorkspacePageContainer } from "../WorkspacePageContainer";

export function NotificationsPage() {
  const environmentId = useEnvironments().environments[0]?.environmentId;
  const projects = useProjects();
  if (environmentId === undefined) {
    return (
      <WorkspacePageContainer width="expanded">
        <h1 className="text-xl font-semibold">
          <T>Notifications</T>
        </h1>
        <p className="text-muted-foreground">
          <T>Connect an environment to inspect notification delivery.</T>
        </p>
      </WorkspacePageContainer>
    );
  }
  const project = projects.find((candidate) => candidate.environmentId === environmentId);
  if (project === undefined) {
    return (
      <WorkspacePageContainer width="expanded">
        <h1 className="text-xl font-semibold">
          <T>Notifications</T>
        </h1>
        <p className="text-muted-foreground">
          <T>Choose a project to inspect notification delivery.</T>
        </p>
      </WorkspacePageContainer>
    );
  }
  return <Notifications environmentId={environmentId} projectId={project.id} />;
}

function Notifications({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const channelsAtom = notificationChannels({ environmentId, input: { projectId } });
  const eventsAtom = notificationEvents({ environmentId, input: { projectId, limit: 50 } });
  const deliveriesAtom = notificationDeliveries({ environmentId, input: { projectId, limit: 50 } });
  const channels = AsyncResult.getOrElse(useAtomValue(channelsAtom), () => null);
  const events = AsyncResult.getOrElse(useAtomValue(eventsAtom), () => null);
  const deliveries = AsyncResult.getOrElse(useAtomValue(deliveriesAtom), () => null);
  const refreshChannels = useAtomRefresh(channelsAtom);
  const refreshDeliveries = useAtomRefresh(deliveriesAtom);
  const refreshEvents = useAtomRefresh(eventsAtom);
  const upsert = useAtomCommand(notificationChannelUpsert);
  const remove = useAtomCommand(notificationChannelDelete);
  const test = useAtomCommand(notificationChannelTest);
  const resend = useAtomCommand(notificationDeliveryResend);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [kind, setKind] = useState<"webhook" | "telegram" | "dingtalk" | "feishu" | "wecom">(
    "webhook",
  );
  const [chatId, setChatId] = useState("");
  const [token, setToken] = useState("");
  const [pending, setPending] = useState(false);
  const kinds = ["webhook", "telegram", "dingtalk", "feishu", "wecom"] as const;
  const addChannel = async () => {
    if (
      name.trim().length === 0 ||
      pending ||
      (kind === "telegram" ? chatId.trim().length === 0 : url.trim().length === 0)
    )
      return;
    setPending(true);
    const config: NotificationChannelConfig =
      kind === "telegram"
        ? {
            kind: "telegram",
            chatId: chatId.trim(),
            ...(token.trim().length === 0 ? {} : { secret: token.trim() }),
          }
        : { kind, url: url.trim() };
    const outcome = await upsert({
      environmentId,
      input: { name: name.trim(), config, filters: {} },
    });
    setPending(false);
    if (outcome._tag === "Success") {
      setName("");
      setUrl("");
      setChatId("");
      setToken("");
      refreshChannels();
    }
  };
  const deleteChannel = async (id: NotificationChannelId) => {
    setPending(true);
    const outcome = await remove({ environmentId, input: { id } });
    setPending(false);
    if (outcome._tag === "Success") refreshChannels();
  };
  const testChannel = async (id: NotificationChannelId) => {
    setPending(true);
    await test({ environmentId, input: { id } });
    setPending(false);
    refreshDeliveries();
    refreshEvents();
  };
  const resendDelivery = async (id: NotificationDeliveryId) => {
    setPending(true);
    const outcome = await resend({ environmentId, input: { id } });
    setPending(false);
    if (outcome._tag === "Success") {
      refreshDeliveries();
      refreshEvents();
    }
  };
  return (
    <WorkspacePageContainer width="expanded">
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">
          <T>Notifications</T>
        </h1>
        <section className="rounded-lg border p-3">
          <h2 className="font-medium">
            <T>Notification channels</T>
          </h2>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={gt`Name`}
              className="w-40"
            />
            <Select
              value={kind}
              onValueChange={(value) => {
                if (
                  value === "webhook" ||
                  value === "telegram" ||
                  value === "dingtalk" ||
                  value === "feishu" ||
                  value === "wecom"
                )
                  setKind(value);
              }}
              items={kinds.map((entry) => ({ value: entry, label: entry }))}
            >
              <SelectTrigger aria-label={gt`Channel kind`} className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {kinds.map((entry) => (
                  <SelectItem key={entry} value={entry}>
                    {entry}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {kind === "telegram" ? (
              <>
                <Input
                  value={chatId}
                  onChange={(event) => setChatId(event.target.value)}
                  placeholder={gt`Chat ID`}
                  className="w-40"
                />
                <Input
                  type="password"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder={gt`Bot token`}
                  className="min-w-48 flex-1"
                />
              </>
            ) : (
              <Input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder={gt`https://example.com/hook`}
                className="min-w-64 flex-1"
              />
            )}
            <Button
              size="compact"
              disabled={
                pending ||
                name.trim().length === 0 ||
                (kind === "telegram" ? chatId.trim().length === 0 : url.trim().length === 0)
              }
              onClick={() => void addChannel()}
            >
              {gt`Add channel`}
            </Button>
          </div>
          {channels === null ? null : channels.channels.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">
              <T>No notification channels configured.</T>
            </p>
          ) : (
            <ul className="mt-2 grid gap-1 text-sm">
              {channels.channels.map((channel) => (
                <li
                  key={channel.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border p-2"
                >
                  <span>
                    {gt`${channel.name} · ${channel.kind}${channel.enabled ? "" : " (disabled)"}`}
                  </span>
                  <span className="flex gap-1">
                    <Button
                      variant="outline"
                      size="compact"
                      disabled={pending}
                      onClick={() => void testChannel(channel.id)}
                    >{gt`Test`}</Button>
                    <Button
                      variant="outline"
                      size="compact"
                      disabled={pending}
                      onClick={() => void deleteChannel(channel.id)}
                    >{gt`Delete`}</Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-lg border p-3">
          <h2 className="font-medium">
            <T>Recent events</T>
          </h2>
          {events === null ? null : events.events.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No notification events yet.</T>
            </p>
          ) : (
            <ul className="mt-2 grid gap-1 text-xs">
              {events.events.slice(0, 20).map((event) => (
                <li key={event.id}>
                  {gt`${event.createdAt} · ${event.type} · ${event.severity ?? "none"}`}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-lg border p-3">
          <h2 className="font-medium">
            <T>Deliveries</T>
          </h2>
          {deliveries === null ? null : deliveries.deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No deliveries yet.</T>
            </p>
          ) : (
            <ul className="mt-2 grid gap-1 text-xs">
              {deliveries.deliveries.slice(0, 30).map((delivery) => (
                <li key={delivery.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {gt`${delivery.status} · attempts ${delivery.attempts} · ${delivery.lastError ?? "none"}`}
                  </span>
                  <Button
                    variant="outline"
                    size="compact"
                    disabled={pending}
                    onClick={() => void resendDelivery(delivery.id)}
                  >{gt`Resend`}</Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </WorkspacePageContainer>
  );
}
