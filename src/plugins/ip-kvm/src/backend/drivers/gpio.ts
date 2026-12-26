import {
  GPIO_COLORS,
  type GpioCell,
  type GpioColor,
  type GpioInput,
  type GpioOutput,
  type GpioState,
} from "../../shared/types.js";
import { num, obj, str } from "./types.js";

/** What kvmd takes as a channel name. */
export const GPIO_CHANNEL = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,254}$/;

function color(value: unknown): GpioColor {
  return (GPIO_COLORS as readonly string[]).includes(str(value))
    ? (value as GpioColor)
    : "green";
}

function cell(value: unknown): GpioCell | null {
  // Config syntax, in case a kvmd sends the table unparsed
  if (typeof value === "string") {
    return { type: "label", text: value.replace(/^#/, "").trim() };
  }
  const item = obj(value);
  const channel = str(item.channel);
  switch (item.type) {
    case "label":
      return { type: "label", text: str(item.text) };
    case "input":
      return channel
        ? { type: "input", channel, color: color(item.color) }
        : null;
    case "output":
      return channel
        ? {
            type: "output",
            channel,
            text: str(item.text) || "Click",
            confirm: item.confirm === true,
            hide: item.hide === true,
          }
        : null;
    default:
      return null;
  }
}

function cells(value: unknown): GpioCell[] {
  if (typeof value === "string") return value ? [cell(value)!] : [];
  if (!Array.isArray(value)) return [];
  return value.map(cell).filter((item): item is GpioCell => item !== null);
}

/**
 * The result of kvmd's GET /api/gpio as a GpioState. The layout comes from
 * model.view (the same table the PiKVM web UI draws its GPIO menu from), what
 * each output can do from model.scheme, and the levels from state.
 */
export function parseGpio(result: Record<string, unknown>): GpioState {
  const model = obj(result.model);
  const scheme = obj(model.scheme);
  const view = obj(model.view);
  const state = obj(result.state);

  const rows: GpioState["rows"] = [];
  for (const row of Array.isArray(view.table) ? view.table : []) {
    // kvmd sends an empty config row as null, the web UI draws a line for it.
    // No separators at the start or twice in a row.
    if (row === null || (Array.isArray(row) && row.length === 0)) {
      if (rows.length > 0 && rows[rows.length - 1] !== null) rows.push(null);
      continue;
    }
    const parsed = cells(row);
    if (parsed.length > 0) rows.push(parsed);
  }
  if (rows[rows.length - 1] === null) rows.pop();

  const inputs: Record<string, GpioInput> = {};
  const inputState = obj(state.inputs);
  for (const channel of new Set([
    ...Object.keys(obj(scheme.inputs)),
    ...Object.keys(inputState),
  ])) {
    const level = obj(inputState[channel]);
    inputs[channel] = {
      online: level.online === true,
      state: level.state === true,
    };
  }

  const outputs: Record<string, GpioOutput> = {};
  const outputScheme = obj(scheme.outputs);
  const outputState = obj(state.outputs);
  for (const channel of new Set([
    ...Object.keys(outputScheme),
    ...Object.keys(outputState),
  ])) {
    const level = obj(outputState[channel]);
    const can = obj(outputScheme[channel]);
    outputs[channel] = {
      online: level.online === true,
      state: level.state === true,
      busy: level.busy === true,
      switch: can.switch === true,
      pulse: (num(obj(can.pulse).delay) ?? 0) > 0,
    };
  }

  return {
    title: cells(obj(view.header).title),
    rows,
    inputs,
    outputs,
  };
}
