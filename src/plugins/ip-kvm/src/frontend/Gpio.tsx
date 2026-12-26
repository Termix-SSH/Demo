import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ToggleRight } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "@termix-ssh/plugin-sdk/frontend";
import {
  Button,
  EmptyState,
  LoadingState,
  NoticePanel,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Switch,
  runVisibleInterval,
  useConfirm,
} from "@termix-ssh/plugin-sdk/ui";
import type { GpioCell, GpioColor, GpioState } from "../shared/types";
import { errorMessage, type KvmApi } from "./api";

// While the menu is open, as often as a person looks at it
export const GPIO_OPEN_MS = 2_000;
// While only the toolbar button shows, to keep its title current
export const GPIO_IDLE_MS = 30_000;

const LED: Record<GpioColor, string> = {
  green: "#22c55e",
  yellow: "#eab308",
  red: "#ef4444",
  blue: "#3b82f6",
  cyan: "#06b6d4",
  magenta: "#d946ef",
  pink: "#f472b6",
  white: "#f8fafc",
};

type Output = Extract<GpioCell, { type: "output" }>;

/** The GPIO menu of a device, read again every `everyMs` while active. */
export function useGpio(
  api: KvmApi,
  deviceId: number,
  active: boolean,
  everyMs: number,
) {
  const [gpio, setGpio] = useState<GpioState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const loading = useRef(false);
  const seq = useRef(0);

  const load = useCallback(
    async (force = false) => {
      // A slow KVM never gets a second read stacked on the first
      if (loading.current && !force) return;
      loading.current = true;
      const mine = ++seq.current;
      try {
        const next = await api.gpio(deviceId);
        if (mine === seq.current) {
          setGpio(next);
          setError(null);
        }
      } catch (failure) {
        if (mine === seq.current) setError(errorMessage(failure));
      } finally {
        if (mine === seq.current) loading.current = false;
      }
    },
    [api, deviceId],
  );

  useEffect(() => {
    if (!active) return;
    void load();
    return runVisibleInterval(() => void load(), everyMs);
  }, [active, everyMs, load]);

  // A new device starts empty
  useEffect(() => {
    setGpio(null);
    setError(null);
  }, [deviceId]);

  const act = useCallback(
    async (channel: string, work: () => Promise<unknown>) => {
      setActing(channel);
      try {
        await work();
      } catch (failure) {
        toast.error(errorMessage(failure));
      } finally {
        setActing(null);
        await load(true);
      }
    },
    [load],
  );

  return { gpio, error, acting, reload: () => load(true), act };
}

/** The words of a title or row, for a button or a confirm question. */
export function cellText(cells: GpioCell[]): string {
  return cells
    .filter((cell) => cell.type === "label")
    .map((cell) => cell.text.trim())
    .filter(Boolean)
    .join(" ");
}

/** The label before an output in its row names it, like "Input 2". */
function outputName(row: GpioCell[], index: number): string {
  for (let at = index - 1; at >= 0; at--) {
    const cell = row[at];
    if (cell.type === "label" && cell.text.trim()) return cell.text.trim();
  }
  const cell = row[index] as Output;
  return cell.text || cell.channel;
}

function Led({
  gpio,
  cell,
}: {
  gpio: GpioState;
  cell: Extract<GpioCell, { type: "input" }>;
}) {
  const { t } = useTranslation();
  const input = gpio.inputs[cell.channel];
  const online = !!input?.online;
  const lit = online && !!input?.state;
  const color = LED[cell.color];
  const label = !online
    ? t("gpio.offline")
    : lit
      ? t("gpio.active")
      : t("gpio.inactive");
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-lit={lit ? "true" : "false"}
      className={`inline-block size-3 shrink-0 rounded-full border ${online ? "" : "opacity-40"}`}
      style={{
        borderColor: color,
        backgroundColor: lit ? color : "transparent",
        boxShadow: lit ? `0 0 6px ${color}` : undefined,
      }}
    />
  );
}

function Cells({
  gpio,
  row,
  canAct,
  acting,
  onPulse,
  onSwitch,
}: {
  gpio: GpioState;
  row: GpioCell[];
  canAct: boolean;
  acting: string | null;
  onPulse: (cell: Output, name: string) => void;
  onSwitch: (cell: Output, name: string, state: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {row.map((cell, index) => {
        if (cell.type === "label") {
          return (
            <td key={index} className="px-1.5 py-1 text-xs whitespace-nowrap">
              {cell.text}
            </td>
          );
        }
        if (cell.type === "input") {
          return (
            <td key={index} className="px-1.5 py-1">
              <Led gpio={gpio} cell={cell} />
            </td>
          );
        }
        const output = gpio.outputs[cell.channel];
        const name = outputName(row, index);
        const disabled =
          !canAct || !output?.online || output.busy || acting === cell.channel;
        const note = !output?.online
          ? t("gpio.offline")
          : output.busy
            ? t("gpio.busy")
            : name;
        return (
          <td key={index} className="px-1.5 py-1">
            <span className="flex items-center gap-2">
              {output?.switch && (
                <Switch
                  checked={output.state}
                  disabled={disabled}
                  aria-label={name}
                  title={note}
                  onCheckedChange={(next) => onSwitch(cell, name, next)}
                />
              )}
              {(output?.pulse || !output?.switch) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled || !output?.pulse}
                  title={note}
                  onClick={() => onPulse(cell, name)}
                >
                  {cell.text}
                </Button>
              )}
            </span>
          </td>
        );
      })}
    </>
  );
}

/** The KVM's GPIO table, laid out like the PiKVM web UI draws it. */
export function GpioTable({
  gpio,
  canAct,
  acting,
  onPulse,
  onSwitch,
}: {
  gpio: GpioState;
  canAct: boolean;
  acting: string | null;
  onPulse: (cell: Output, name: string) => void;
  onSwitch: (cell: Output, name: string, state: boolean) => void;
}) {
  const width = Math.max(1, ...gpio.rows.map((row) => row?.length ?? 0));
  return (
    <table className="border-collapse">
      <tbody>
        {gpio.rows.map((row, index) =>
          row === null ? (
            <tr key={index} aria-hidden="true">
              <td colSpan={width} className="py-1">
                <div className="border-t border-border" />
              </td>
            </tr>
          ) : (
            <tr key={index}>
              <Cells
                gpio={gpio}
                row={row}
                canAct={canAct}
                acting={acting}
                onPulse={onPulse}
                onSwitch={onSwitch}
              />
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}

/** Title cells, LEDs included, as one line. */
function Title({ gpio }: { gpio: GpioState }) {
  if (gpio.title.length === 0) return null;
  return (
    <span className="flex items-center gap-2 text-xs font-semibold">
      {gpio.title.map((cell, index) =>
        cell.type === "label" ? (
          <span key={index}>{cell.text}</span>
        ) : cell.type === "input" ? (
          <Led key={index} gpio={gpio} cell={cell} />
        ) : null,
      )}
    </span>
  );
}

/** Pulse and switch with the confirm question the KVM asks for. */
function useActions(
  api: KvmApi,
  deviceId: number,
  act: (channel: string, work: () => Promise<unknown>) => Promise<void>,
  after?: (cell: Output) => void,
) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  return {
    async pulse(cell: Output, name: string) {
      if (
        cell.confirm &&
        !(await confirm({
          title: t("gpio.confirmPulse", { name }),
          confirmLabel: cell.text,
        }))
      ) {
        return;
      }
      after?.(cell);
      await act(cell.channel, () => api.gpioPulse(deviceId, cell.channel));
    },
    async switch(cell: Output, name: string, state: boolean) {
      const word = t(state ? "gpio.on" : "gpio.off");
      if (
        cell.confirm &&
        !(await confirm({
          title: t("gpio.confirmSwitch", { name, state: word.toLowerCase() }),
          confirmLabel: word,
        }))
      ) {
        return;
      }
      after?.(cell);
      await act(cell.channel, () =>
        api.gpioSwitch(deviceId, cell.channel, state),
      );
    },
  };
}

/**
 * The GPIO menu in the screen toolbar, like the one in PiKVM's own top bar.
 * Shown only when the KVM has a GPIO table.
 */
export function GpioMenu({
  api,
  deviceId,
  active,
}: {
  api: KvmApi;
  deviceId: number;
  active: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { gpio, error, acting, act } = useGpio(
    api,
    deviceId,
    active,
    open ? GPIO_OPEN_MS : GPIO_IDLE_MS,
  );
  // An output marked hide closes the menu when it is used
  const actions = useActions(api, deviceId, act, (cell) => {
    if (cell.hide) setOpen(false);
  });
  if (!gpio || gpio.rows.length === 0) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline">
          {cellText(gpio.title) || t("gpio.title")}
          <ChevronDown className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto max-w-[90vw] p-2">
        <div className="flex flex-col gap-2">
          <Title gpio={gpio} />
          {error && <span className="text-xs text-destructive">{error}</span>}
          <GpioTable
            gpio={gpio}
            canAct
            acting={acting}
            onPulse={(cell, name) => void actions.pulse(cell, name)}
            onSwitch={(cell, name, state) =>
              void actions.switch(cell, name, state)
            }
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The GPIO tab of a device. */
export function GpioPanel({
  api,
  deviceId,
  active,
}: {
  api: KvmApi;
  deviceId: number;
  active: boolean;
}) {
  const { t } = useTranslation();
  const { gpio, error, acting, reload, act } = useGpio(
    api,
    deviceId,
    active,
    GPIO_OPEN_MS,
  );
  const actions = useActions(api, deviceId, act);

  if (error && !gpio) {
    return (
      <div className="p-3">
        <NoticePanel
          icon={ToggleRight}
          tone="destructive"
          title={error}
          action={
            <Button variant="outline" onClick={() => void reload()}>
              {t("gpio.retry")}
            </Button>
          }
        />
      </div>
    );
  }
  if (!gpio) return <LoadingState label={t("gpio.loading")} />;
  if (gpio.rows.length === 0) {
    return <EmptyState icon={ToggleRight} title={t("gpio.empty")} />;
  }
  return (
    <div className="flex flex-col gap-3 p-3">
      <Title gpio={gpio} />
      {error && <span className="text-xs text-destructive">{error}</span>}
      <GpioTable
        gpio={gpio}
        canAct
        acting={acting}
        onPulse={(cell, name) => void actions.pulse(cell, name)}
        onSwitch={(cell, name, state) => void actions.switch(cell, name, state)}
      />
    </div>
  );
}
