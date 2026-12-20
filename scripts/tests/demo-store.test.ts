import assert from "node:assert/strict";
import { test } from "node:test";

const values = new Map<string, string>();
const page = new EventTarget();
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value),
  removeItem: (key: string) => values.delete(key),
  clear: () => values.clear(),
};

Object.defineProperties(globalThis, {
  localStorage: { value: storage },
  sessionStorage: { value: storage },
  document: { value: { cookie: "" } },
  window: {
    value: Object.assign(page, {
      location: { reload: () => page.dispatchEvent(new Event("pagehide")) },
    }),
  },
});

const { resetDemo, value } = await import("../../src/demo/backend/store");

test("flushes a saved preference when the page reloads", () => {
  const preferences = value("test-preferences", () => ({ page: "dashboard" }));
  preferences.set({ page: "credentials" });
  page.dispatchEvent(new Event("pagehide"));

  const stored = value("test-preferences", () => ({ page: "dashboard" }));
  assert.equal(stored.get().page, "credentials");
});

test("reset discards pending saves before the page reloads", () => {
  const session = value<string | null>("test-session", () => null);
  session.set("test");
  resetDemo();

  const stored = value<string | null>("test-session", () => null);
  assert.equal(stored.get(), null);
});
