import { useEffect, useSyncExternalStore } from "react";
import { getConnectAi } from "./api";

let enabled = false;
let loaded: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

/** Asks the server again whether an admin turned Connect AI on. */
export function refreshConnectAi(): Promise<boolean> {
  loaded = getConnectAi()
    .catch(() => false)
    .then((next) => {
      if (next !== enabled) {
        enabled = next;
        listeners.forEach((listener) => listener());
      }
      return next;
    });
  return loaded;
}

export function useConnectAi(): boolean {
  useEffect(() => {
    if (!loaded) void refreshConnectAi();
  }, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => enabled,
  );
}
