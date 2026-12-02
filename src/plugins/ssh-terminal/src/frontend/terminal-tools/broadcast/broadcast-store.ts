import { useMemo, useSyncExternalStore } from "react";
import type { TermixApp } from "@termix-ssh/plugin-sdk/frontend";
import {
  getSessionHandle,
  inputSessionsSnapshot,
  listSessions,
  subscribeInputSessions,
  subscribeSessions,
  type TerminalSessionInfo,
} from "../../session-registry";
import {
  listRemoteSessions,
  remoteSession,
  subscribeRemoteSessions,
} from "../../session-hub";
import {
  applyBroadcast,
  type BroadcastPayload,
  type BroadcastResult,
  type PasswordFillResult,
} from "./broadcast-apply";
import { isSignalKey, stripTerminalReplies } from "./translate-input";

export interface BroadcastState {
  members: readonly string[];
  paused: boolean;
  /** Members asking for a password right now. */
  atPrompt: readonly string[];
}

export interface BroadcastCounts {
  sent: number;
  skipped: number;
}

export interface PasswordFillCounts {
  filled: number;
  notAsking: number;
  noPassword: number;
}

const IDLE: BroadcastState = { members: [], paused: false, atPrompt: [] };

// Since 26.11.2 every tab is its own frame, so the group lives in the
// background frame and tab frames follow it. Without frames it lives here.
const WATCH = "ssh-terminal.broadcast.watch";
const SET = "ssh-terminal.broadcast.set";
const PAUSE = "ssh-terminal.broadcast.pause";
const PROMPT = "ssh-terminal.broadcast.prompt";
const MIRROR = "ssh-terminal.broadcast.mirror";
const SEND = "ssh-terminal.broadcast.send";
const FILL = "ssh-terminal.broadcast.fill";
const PRIVATE = { private: true } as { permission?: string };

type Invoke = TermixApp["invokeAction"];

let state = IDLE;
let stopWatchingSessions: (() => void) | null = null;
const promptIds = new Set<string>();
const listeners = new Set<() => void>();
/** In the background frame: tab frames following the group. */
const watchers = new Set<(state: BroadcastState) => unknown>();
/** In a tab frame: how it reaches the group. */
let invoke: Invoke | null = null;

function show(next: BroadcastState): void {
  state = next;
  for (const listener of [...listeners]) listener();
}

function publish(next: Omit<BroadcastState, "atPrompt">): void {
  show({
    ...next,
    atPrompt: next.members.filter((id) => promptIds.has(id)),
  });
  for (const watcher of [...watchers]) {
    void Promise.resolve(watcher(state)).catch(() => watchers.delete(watcher));
  }
}

function tell(action: string, ...args: unknown[]): void {
  void invoke?.(action, ...args).catch(() => {});
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getBroadcastState(): BroadcastState {
  return state;
}

export function useBroadcast(): BroadcastState {
  return useSyncExternalStore(subscribe, getBroadcastState);
}

/** The SSH terminals a group can reach, in every tab. */
export function useBroadcastSessions(): TerminalSessionInfo[] {
  const all = useSyncExternalStore(
    subscribeInputSessions,
    inputSessionsSnapshot,
  );
  return useMemo(
    () => all.filter((session) => session.kind !== "local"),
    [all],
  );
}

function openIds(): Set<string> {
  return new Set(
    [...listSessions(), ...listRemoteSessions()].map((session) => session.id),
  );
}

// Closed tabs leave the group, and a group of one has nobody left to reach.
function pruneClosedSessions(): void {
  const open = openIds();
  const members = state.members.filter((id) => open.has(id));
  if (members.length === state.members.length) return;
  if (
    members.length === 0 ||
    (state.members.length >= 2 && members.length <= 1)
  )
    stopBroadcast();
  else publish({ ...state, members });
}

export function stopBroadcast(): void {
  if (invoke) {
    tell(SET, []);
    return;
  }
  stopWatchingSessions?.();
  stopWatchingSessions = null;
  publish(IDLE);
}

export function setBroadcastMembers(members: readonly string[]): void {
  if (invoke) {
    tell(SET, [...new Set(members)]);
    return;
  }
  if (members.length === 0) {
    stopBroadcast();
    return;
  }
  if (!stopWatchingSessions) {
    const stopLocal = subscribeSessions(pruneClosedSessions);
    const stopRemote = subscribeRemoteSessions(pruneClosedSessions);
    stopWatchingSessions = () => {
      stopLocal();
      stopRemote();
    };
  }
  publish({ ...state, members: [...new Set(members)] });
}

/** Starts a group, adds the terminal to it, or ends it from a member. */
export function toggleBroadcast(id: string): void {
  if (state.members.includes(id)) stopBroadcast();
  else setBroadcastMembers([...state.members, id]);
}

export function setBroadcastPaused(paused: boolean): void {
  if (invoke) tell(PAUSE, paused);
  else publish({ ...state, paused });
}

export function reportPasswordPrompt(id: string, asking: boolean): void {
  if (promptIds.has(id) === asking) return;
  if (asking) promptIds.add(id);
  else promptIds.delete(id);
  if (invoke) tell(PROMPT, id, asking);
  else if (state.members.includes(id)) publish(state);
}

/** Types into one member, here or in the frame that holds it. */
function deliver(
  id: string,
  payload: BroadcastPayload,
): BroadcastResult | Promise<BroadcastResult> {
  const own = getSessionHandle(id);
  if (own) return applyBroadcast(own, payload);
  const published = remoteSession(id);
  if (!published) return "skipped";
  return published.call("broadcast", payload).then(
    (result) => (result === "sent" ? "sent" : "skipped"),
    () => "skipped" as const,
  );
}

function mirrorFrom(sourceId: string, payload: BroadcastPayload): void {
  if (state.paused || !state.members.includes(sourceId)) return;
  for (const id of state.members) {
    if (id !== sourceId) void deliver(id, payload);
  }
}

/** Hands what a member's user typed to the rest of the group. */
export function mirrorTypedInput(sourceId: string, data: string): void {
  if (state.paused || !state.members.includes(sourceId)) return;
  const source = getSessionHandle(sourceId);
  if (!source) return;
  const typed = stripTerminalReplies(data);
  if (!typed) return;
  const signal = isSignalKey(typed);
  // A password typed here must never reach the other hosts.
  if (source.isAtPasswordPrompt() && !signal) return;
  const payload: BroadcastPayload = {
    kind: "typed",
    typed,
    modes: source.getInputModes(),
    signal,
  };
  if (invoke) tell(MIRROR, sourceId, payload);
  else mirrorFrom(sourceId, payload);
}

async function sendHere(payload: BroadcastPayload): Promise<BroadcastCounts> {
  const results = await Promise.all(
    state.members.map((id) => deliver(id, payload)),
  );
  const sent = results.filter((result) => result === "sent").length;
  return { sent, skipped: results.length - sent };
}

/** Sends text from the compose box or the send key menu to every member. */
export async function sendToBroadcastGroup(
  text: string,
  options: { run?: boolean; raw?: boolean } = {},
): Promise<BroadcastCounts> {
  const payload: BroadcastPayload = { kind: "text", text, ...options };
  if (!invoke) return sendHere(payload);
  try {
    return (await invoke(SEND, payload)) as BroadcastCounts;
  } catch {
    return { sent: 0, skipped: state.members.length };
  }
}

async function fillOne(id: string): Promise<PasswordFillResult> {
  const own = getSessionHandle(id);
  if (own) return own.fillPassword();
  const published = remoteSession(id);
  if (!published) return "no-prompt";
  const result = await published.call("fillPassword");
  return result === "filled" || result === "no-password" ? result : "no-prompt";
}

/** Fills only the terminals that are asking, each with its own host's password. */
export async function fillPasswords(
  ids: readonly string[],
): Promise<PasswordFillCounts> {
  if (invoke) {
    try {
      return (await invoke(FILL, [...ids])) as PasswordFillCounts;
    } catch {
      return { filled: 0, notAsking: 0, noPassword: ids.length };
    }
  }
  const counts: PasswordFillCounts = { filled: 0, notAsking: 0, noPassword: 0 };
  const results = await Promise.all(
    ids.map((id) => fillOne(id).catch(() => "no-password" as const)),
  );
  for (const result of results) {
    if (result === "filled") counts.filled++;
    else if (result === "no-prompt") counts.notAsking++;
    else counts.noPassword++;
  }
  return counts;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

function isPayload(value: unknown): value is BroadcastPayload {
  const payload = value as BroadcastPayload | null;
  return (
    (payload?.kind === "typed" && typeof payload.typed === "string") ||
    (payload?.kind === "text" && typeof payload.text === "string")
  );
}

/** Wires the group across this plugin's frames. Run once from activate. */
export function connectBroadcast(
  app: Pick<TermixApp, "frame" | "invokeAction" | "registerAction">,
): void {
  if (!app.frame) return;
  if (app.frame.role === "view") {
    invoke = app.invokeAction;
    const call = app.invokeAction;
    // The background frame may still be starting.
    const watch = (tries: number) => {
      void call(WATCH, (next: BroadcastState) => show(next)).catch(() => {
        if (tries > 0) setTimeout(() => watch(tries - 1), 500);
      });
    };
    watch(10);
    return;
  }
  app.registerAction(
    WATCH,
    ((watcher: (next: BroadcastState) => unknown) => {
      watchers.add(watcher);
      void Promise.resolve(watcher(state)).catch(() =>
        watchers.delete(watcher),
      );
      return () => watchers.delete(watcher);
    }) as never,
    PRIVATE,
  );
  app.registerAction(
    SET,
    ((members: unknown) => setBroadcastMembers(strings(members))) as never,
    PRIVATE,
  );
  app.registerAction(
    PAUSE,
    ((paused: unknown) => setBroadcastPaused(paused === true)) as never,
    PRIVATE,
  );
  app.registerAction(
    PROMPT,
    ((id: unknown, asking: unknown) => {
      if (typeof id === "string") reportPasswordPrompt(id, asking === true);
    }) as never,
    PRIVATE,
  );
  app.registerAction(
    MIRROR,
    ((sourceId: unknown, payload: unknown) => {
      if (typeof sourceId === "string" && isPayload(payload)) {
        mirrorFrom(sourceId, payload);
      }
    }) as never,
    PRIVATE,
  );
  app.registerAction(
    SEND,
    ((payload: unknown) =>
      isPayload(payload)
        ? sendHere(payload)
        : { sent: 0, skipped: state.members.length }) as never,
    PRIVATE,
  );
  app.registerAction(
    FILL,
    ((ids: unknown) => fillPasswords(strings(ids))) as never,
    PRIVATE,
  );
}

/** Test seam. */
export function resetBroadcastStore(): void {
  invoke = null;
  watchers.clear();
  stopBroadcast();
  promptIds.clear();
}
