import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function ensureStorage(name: 'localStorage' | 'sessionStorage'): void {
  const existing = (globalThis as Record<string, unknown>)[name] as
    | Partial<Storage>
    | undefined;
  if (!existing || typeof existing.clear !== 'function') {
    const mem = createMemoryStorage();
    Object.defineProperty(globalThis, name, {
      value: mem,
      configurable: true,
      writable: true,
    });
    if (typeof window !== 'undefined') {
      Object.defineProperty(window, name, {
        value: mem,
        configurable: true,
        writable: true,
      });
    }
  }
}

ensureStorage('localStorage');
ensureStorage('sessionStorage');

afterEach(() => {
  cleanup();
  ensureStorage('localStorage');
  ensureStorage('sessionStorage');
  localStorage.clear();
  sessionStorage.clear();
});
