import assert from "node:assert/strict";
import test from "node:test";
import {
  loadTheme,
  loadThemeMode,
  resolveTheme,
  saveThemeMode,
} from "../src/utils/theme.ts";

function stubWindow({ stored = null, prefersLight = false } = {}) {
  const store = new Map(stored ? [["fitmentor.theme.v1", stored]] : []);
  const listeners = [];
  globalThis.window = {
    localStorage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
    },
    matchMedia: (query) => ({
      matches: query.includes("light") ? prefersLight : !prefersLight,
      media: query,
      addEventListener: (_event, cb) => listeners.push(cb),
      addListener: (cb) => listeners.push(cb),
    }),
    dispatchEvent: () => true,
  };
  globalThis.localStorage = globalThis.window.localStorage;
  return { store, listeners };
}

test("fresh installs default to system mode", () => {
  stubWindow();
  assert.equal(loadThemeMode(), "system");
});

test("stored explicit choices are respected", () => {
  stubWindow({ stored: "light" });
  assert.equal(loadThemeMode(), "light");
  assert.equal(resolveTheme(), "light");
  stubWindow({ stored: "dark" });
  assert.equal(loadThemeMode(), "dark");
  assert.equal(resolveTheme(), "dark");
});

test("garbage stored values fall back to system", () => {
  stubWindow({ stored: "banana" });
  assert.equal(loadThemeMode(), "system");
});

test("system mode resolves from the OS preference", () => {
  stubWindow({ stored: "system", prefersLight: true });
  assert.equal(resolveTheme(), "light");
  stubWindow({ stored: "system", prefersLight: false });
  assert.equal(resolveTheme(), "dark");
  assert.equal(loadTheme(), "dark");
});

test("saving system persists and registers the OS change listener once", () => {
  const { store, listeners } = stubWindow({ prefersLight: true });
  assert.equal(saveThemeMode("system"), "light");
  assert.equal(store.get("fitmentor.theme.v1"), "system");
  assert.equal(listeners.length, 1);
  saveThemeMode("dark");
  assert.equal(store.get("fitmentor.theme.v1"), "dark");
  assert.equal(listeners.length, 1);
});
