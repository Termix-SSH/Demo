import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type TabsApi,
  useCurrentUser,
  useHosts,
  useToast,
  useTranslation,
} from "@termix-ssh/plugin-sdk/frontend";
import {
  Button,
  Checkbox,
  EmptyState,
  Field,
  Input,
  ListRow,
  NoticePanel,
  PANEL,
  PanelShell,
  Segmented,
  TileStack,
  copyToClipboard,
  getBasePath,
  getMyApiKeys,
  revokeMyApiKey,
  type ApiKey,
  type CreatedApiKey,
} from "@termix-ssh/plugin-sdk/ui";
import * as ui from "@termix-ssh/plugin-sdk/ui";
import { Activity, Bot, Copy, KeyRound, ShieldAlert } from "lucide-react";
import { errorText, listApprovals, listRuns, type Run } from "./api";
import {
  AI_CLIENTS,
  keyMakerFrom,
  mcpUrl,
  setupFor,
  type AiClient,
} from "./connect-ai";
import { hostLabel } from "./hosts";
import { Section, StateBadge, when } from "./parts";

const OPERATIONS_TAB = "operations";
const ACCESS = ["operations:read", "operations:run"] as const;
type Access = (typeof ACCESS)[number];

interface Grant {
  hostIds?: number[];
  autoApprove?: boolean;
}

const keyMaker = () =>
  keyMakerFrom<Grant, CreatedApiKey & Grant>(ui as unknown);

type HeldKey = ApiKey & { hostIds?: string | null; autoApprove?: boolean };

function scopesOf(key: ApiKey): string[] {
  const raw = key.scopes as unknown;
  if (Array.isArray(raw)) return raw;
  try {
    return typeof raw === "string" ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function hostCount(key: HeldKey): number | null {
  try {
    return key.hostIds ? (JSON.parse(key.hostIds) as number[]).length : null;
  } catch {
    return 0;
  }
}

/** One place to give an outside AI tool a key, and see what it did with it. */
export function ConnectAiTab({ tabs }: { tabs: TabsApi }) {
  const { t } = useTranslation();
  const toast = useToast();
  const user = useCurrentUser();
  const { hosts } = useHosts();

  const [client, setClient] = useState<AiClient>("claude");
  const [url, setUrl] = useState(() =>
    mcpUrl(window.location.origin, getBasePath()),
  );
  const [access, setAccess] = useState<Access>("operations:run");
  const [allHosts, setAllHosts] = useState(true);
  const [picked, setPicked] = useState<number[]>([]);
  const [autoApprove, setAutoApprove] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [keys, setKeys] = useState<HeldKey[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [waiting, setWaiting] = useState(0);

  const load = useCallback(async () => {
    const [mine, recent, approvals] = await Promise.all([
      getMyApiKeys().catch(() => ({ apiKeys: [] })),
      listRuns({ limit: 100 }).catch(() => []),
      listApprovals().catch(() => []),
    ]);
    setKeys(
      mine.apiKeys.filter((key) =>
        scopesOf(key).some((scope) => scope.startsWith("operations:")),
      ),
    );
    setRuns(recent.filter((run) => run.origin?.via === "mcp").slice(0, 10));
    setWaiting(
      approvals.filter((item) => item.run.origin?.via === "mcp").length,
    );
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const setup = useMemo(
    () => setupFor(client, url, token ?? t("connect.keyPlaceholder")),
    [client, url, token, t],
  );

  const toggleHost = (id: number) =>
    setPicked((now) =>
      now.includes(id) ? now.filter((entry) => entry !== id) : [...now, id],
    );

  const create = async () => {
    const makeKey = keyMaker();
    if (!user || !makeKey) return;
    const grant: Grant = {
      ...(allHosts ? {} : { hostIds: picked }),
      ...(autoApprove ? { autoApprove: true } : {}),
    };
    setBusy(true);
    try {
      const key = await makeKey(
        t("connect.keyName", { client: t(`connect.clients.${client}`) }),
        [access],
        grant,
      );
      setToken(key.token);
      await load();
    } catch (error) {
      toast.error(errorText(error, t("connect.createFailed")));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (await copyToClipboard(setup)) toast.success(t("connect.copied"));
    else toast.error(t("connect.copyFailed"));
  };

  const revoke = async (key: ApiKey) => {
    try {
      await revokeMyApiKey(key.id);
      await load();
    } catch (error) {
      toast.error(errorText(error, t("connect.revokeFailed")));
    }
  };

  const canMake = keyMaker() !== null;
  const canCreate =
    canMake && !!user?.isAdmin && (allHosts || picked.length > 0);

  const level = (scope: string) => scope.replace("operations:", "");

  return (
    <div className="h-full w-full overflow-hidden">
      <PanelShell icon={<Bot className="size-4" />} title={t("connect.title")}>
        <TileStack>
          <p className={`${PANEL.body} text-xs text-muted-foreground`}>
            {t("connect.intro")}
          </p>

          <Section title={t("connect.stepAccess")}>
            <Field label={t("connect.access")}>
              <Segmented
                value={access}
                onChange={(next: Access) => setAccess(next)}
                options={ACCESS.map((value) => ({
                  value,
                  label: t(`connect.accessOptions.${level(value)}`),
                }))}
              />
            </Field>
            <Field label={t("connect.hosts")}>
              <label className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={allHosts}
                  onCheckedChange={(checked) => setAllHosts(checked === true)}
                />
                {t("connect.allHosts")}
              </label>
              {!allHosts && (
                <div className="mt-2 flex max-h-48 flex-col gap-1 overflow-auto border border-border p-2 text-xs thin-scrollbar">
                  {hosts.map((host) => (
                    <label key={host.id} className="flex items-center gap-2">
                      <Checkbox
                        checked={picked.includes(Number(host.id))}
                        onCheckedChange={() => toggleHost(Number(host.id))}
                      />
                      {hostLabel(host)}
                    </label>
                  ))}
                </div>
              )}
            </Field>
            {access === "operations:run" && (
              <Field
                label={t("connect.approval")}
                hint={t(
                  autoApprove
                    ? "connect.autoApproveOn"
                    : "connect.autoApproveOff",
                )}
              >
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox
                    checked={autoApprove}
                    onCheckedChange={(checked) =>
                      setAutoApprove(checked === true)
                    }
                  />
                  {t("connect.autoApprove")}
                </label>
              </Field>
            )}
            {!canMake ? (
              <NoticePanel icon={ShieldAlert} title={t("connect.needsNewer")} />
            ) : user?.isAdmin ? (
              <div>
                <Button
                  size="sm"
                  disabled={busy || !canCreate}
                  onClick={() => void create()}
                >
                  {t("connect.create")}
                </Button>
              </div>
            ) : (
              <NoticePanel icon={ShieldAlert} title={t("connect.adminOnly")} />
            )}
          </Section>

          <Section
            title={t("connect.stepSetup")}
            action={
              <Button size="sm" variant="outline" onClick={() => void copy()}>
                <Copy className="size-3.5" />
                {t("connect.copy")}
              </Button>
            }
          >
            <Segmented
              value={client}
              onChange={(next: AiClient) => setClient(next)}
              options={AI_CLIENTS.map((entry) => ({
                value: entry,
                label: t(`connect.clients.${entry}`),
              }))}
            />
            <Field label={t("connect.address")} hint={t("connect.addressHint")}>
              <Input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </Field>
            <p className="text-xs text-muted-foreground">
              {t(`connect.where.${client}`)}
            </p>
            <pre className="overflow-auto whitespace-pre-wrap break-all border border-border bg-muted/40 p-2 font-mono text-[11px]">
              {setup}
            </pre>
            {token && (
              <p className="text-xs text-muted-foreground">
                {t("connect.shownOnce")}
              </p>
            )}
          </Section>

          <Section title={t("connect.keys")} flush>
            {keys.length === 0 ? (
              <EmptyState icon={KeyRound} title={t("connect.noKeys")} />
            ) : (
              keys.map((key) => {
                const count = hostCount(key);
                return (
                  <ListRow
                    key={key.id}
                    icon={<KeyRound className="size-3.5" />}
                    title={key.name}
                    meta={[
                      t(
                        `connect.accessOptions.${level(scopesOf(key)[0] ?? "")}`,
                      ),
                      count === null
                        ? t("connect.allHosts")
                        : t("connect.hostCount", { count }),
                      key.autoApprove && t("connect.noApproval"),
                      key.lastUsedAt
                        ? t("connect.lastUsed", { time: when(key.lastUsedAt) })
                        : t("connect.neverUsed"),
                    ]
                      .filter(Boolean)
                      .join(" | ")}
                    trailing={
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void revoke(key)}
                      >
                        {t("connect.revoke")}
                      </Button>
                    }
                  />
                );
              })
            )}
          </Section>

          <Section
            title={t("connect.activity")}
            flush
            action={
              waiting > 0 && (
                <Button
                  size="sm"
                  onClick={() =>
                    tabs.openSingletonTab(OPERATIONS_TAB, {
                      data: { view: "approvals" },
                    })
                  }
                >
                  {t("connect.waiting", { count: waiting })}
                </Button>
              )
            }
          >
            {runs.length === 0 ? (
              <EmptyState icon={Activity} title={t("connect.noActivity")} />
            ) : (
              runs.map((run) => (
                <ListRow
                  key={run.id}
                  title={[run.actionId, run.hostName]
                    .filter(Boolean)
                    .join(" | ")}
                  meta={run.summary}
                  badges={<StateBadge state={run.status} />}
                  trailing={
                    <span className="text-xs text-muted-foreground">
                      {when(run.createdAt)}
                    </span>
                  }
                />
              ))
            )}
          </Section>
        </TileStack>
      </PanelShell>
    </div>
  );
}
