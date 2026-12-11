import { useEffect, useState } from "react";
import {
  usePermission,
  useToast,
  useTranslation,
  type HostDraft,
} from "@termix-ssh/plugin-sdk/frontend";
import { Copy, Plus, RefreshCw, Terminal } from "lucide-react";
import {
  Button,
  LoadingState,
  TOOLBAR_FIT,
  copyToClipboard,
} from "@termix-ssh/plugin-sdk/ui";
import { Input, PanelSearch } from "@termix-ssh/plugin-sdk/ui";
import type { PluginHostRecord as Host } from "@termix-ssh/plugin-sdk/frontend";
import { getTailscaleDevices } from "./tailscale-api";
import { createQuickConnectHost } from "@termix-ssh/plugin-sdk/ui";

interface TailscaleDevice {
  id: string;
  name: string;
  hostname: string;
  addresses: string[];
  os: string;
  lastSeen: string;
}

interface TailscaleDevicesPanelProps {
  onConnect: (host: Host, type: "terminal") => void;
  /** Absent when the shell cannot open the host editor. */
  onAddHost?: (draft: HostDraft) => void;
}

function deviceIp(device: TailscaleDevice): string {
  return (
    device.addresses.find((a) => a.startsWith("100.")) ??
    device.addresses[0] ??
    ""
  );
}

export function TailscaleDevicesPanel(props: TailscaleDevicesPanelProps) {
  const { t } = useTranslation();
  const allowed = usePermission("devices.view");
  if (!allowed) {
    return (
      <p className="p-3 text-xs text-muted-foreground">
        {t("tailscale.devicesUnavailable")}
      </p>
    );
  }
  return <DeviceList {...props} />;
}

function DeviceList({ onConnect, onAddHost }: TailscaleDevicesPanelProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const [devices, setDevices] = useState<TailscaleDevice[]>([]);
  const [query, setQuery] = useState("");
  const [hasApiKey, setHasApiKey] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [usernames, setUsernames] = useState<Record<string, string>>({});

  function load() {
    setLoading(true);
    setError(false);
    getTailscaleDevices()
      .then((res) => {
        setDevices(res.devices);
        setHasApiKey(res.hasApiKey);
      })
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }

  useEffect(load, []);

  function usernameFor(device: TailscaleDevice): string {
    return usernames[device.id]?.trim() || "root";
  }

  function copyIp(ip: string) {
    void copyToClipboard(ip).then((ok) =>
      ok
        ? toast.success(t("hosts.tailscaleIpCopied"))
        : toast.error(t("hosts.tailscaleIpCopyFailed")),
    );
  }

  function addHost(device: TailscaleDevice) {
    const ip = deviceIp(device);
    if (!ip || !onAddHost) return;
    onAddHost({
      name: device.hostname || device.name,
      ip,
      port: 22,
      username: usernameFor(device),
      authType: "tailscale",
    });
  }

  function connect(device: TailscaleDevice) {
    const ip = deviceIp(device);
    if (!ip) return;
    const username = usernameFor(device);
    const host = createQuickConnectHost({
      ip,
      port: 22,
      username,
      authType: "tailscale",
    }) as unknown as Host;
    onConnect(host, "terminal");
  }

  const q = query.trim().toLowerCase();
  const shown = q
    ? devices.filter((device) =>
        [device.hostname, device.name, device.os, ...device.addresses]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(q)),
      )
    : devices;

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-y-auto">
      <div className="flex items-center justify-between px-3 py-2 border-b border-border">
        <span className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
          {t("nav.tailscale")}
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="size-6 text-muted-foreground hover:text-foreground"
          onClick={load}
          aria-label={t("tailscale.refreshDevices")}
          disabled={loading}
        >
          <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
        </Button>
      </div>

      {!loading && hasApiKey && !error && devices.length > 0 && (
        <div className={`border-b border-border px-3 py-2 ${TOOLBAR_FIT}`}>
          <PanelSearch
            value={query}
            onChange={setQuery}
            placeholder={t("tailscale.searchDevices")}
            fill
          />
        </div>
      )}

      <div className="flex flex-col gap-2 p-3">
        {loading && (
          <LoadingState
            compact
            label={t("hosts.tailscaleLoadingDevices")}
            className="px-0"
          />
        )}

        {!loading && !hasApiKey && (
          <p className="text-[10px] text-muted-foreground">
            {t("hosts.tailscaleNoApiKey")}
          </p>
        )}

        {!loading && hasApiKey && error && (
          <p className="text-[10px] text-muted-foreground">
            {t("hosts.tailscaleDeviceLoadFailed")}
          </p>
        )}

        {!loading && hasApiKey && !error && devices.length === 0 && (
          <p className="text-[10px] text-muted-foreground">
            {t("hosts.tailscaleNoDevices")}
          </p>
        )}

        {!loading &&
          hasApiKey &&
          !error &&
          devices.length > 0 &&
          shown.length === 0 && (
            <p className="text-[10px] text-muted-foreground">
              {t("tailscale.noDeviceMatches")}
            </p>
          )}

        {!loading &&
          hasApiKey &&
          !error &&
          shown.map((device) => {
            const ip = deviceIp(device);
            return (
              <div
                key={device.id}
                className="flex flex-col gap-1.5 border border-border p-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-semibold min-w-0 break-all">
                    {device.hostname || device.name}
                  </span>
                  {device.os && (
                    <span className="shrink-0 border border-border px-1 text-[10px] text-muted-foreground">
                      {device.os}
                    </span>
                  )}
                </div>
                {ip && (
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-muted-foreground font-mono">
                      {ip}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-5 text-muted-foreground hover:text-foreground"
                      title={t("hosts.tailscaleCopyIp")}
                      aria-label={t("hosts.tailscaleCopyIp")}
                      onClick={() => copyIp(ip)}
                    >
                      <Copy className="size-3" />
                    </Button>
                  </div>
                )}
                <Input
                  placeholder={t("newUi.sidebar.quickConnect.usernameLabel")}
                  value={usernames[device.id] ?? "root"}
                  onChange={(e) =>
                    setUsernames((prev) => ({
                      ...prev,
                      [device.id]: e.target.value,
                    }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") connect(device);
                  }}
                  className="h-8 text-xs"
                />
                <div className="flex gap-1.5">
                  <Button
                    onClick={() => connect(device)}
                    disabled={!ip}
                    className="flex-1 gap-1.5 border-accent-brand/40 text-xs text-accent-brand hover:bg-accent-brand/10 hover:text-accent-brand dark:border-accent-brand/40"
                    variant="outline"
                  >
                    <Terminal className="size-3.5" />
                    {t("newUi.sidebar.quickConnect.connectToTerminal")}
                  </Button>
                  {onAddHost && (
                    <Button
                      onClick={() => addHost(device)}
                      disabled={!ip}
                      variant="outline"
                      className="shrink-0 gap-1 text-xs"
                    >
                      <Plus className="size-3.5" />
                      {t("hosts.tailscaleAddHost")}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
      </div>
    </div>
  );
}
