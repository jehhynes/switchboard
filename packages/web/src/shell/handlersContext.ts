import { createContext } from 'preact';
import type { Context } from 'preact';
import { useContext } from 'preact/hooks';

/** A Preact context of handlers with its provider, and the hook that reads it. */
export interface HandlersContext<T> {
  Provider: Context<T | null>['Provider'];
  use(): T;
}

/**
 * A context of handlers that its components must be drawn inside: reading it with no provider above throws, so a component drawn without its
 * handlers fails when drawn instead of doing nothing when pressed.
 */
export function handlersContext<T>(name: string): HandlersContext<T> {
  const context = createContext<T | null>(null);

  return {
    Provider: context.Provider,
    use() {
      const handlers = useContext(context);

      if (handlers === null) throw new Error(`${name} drawn outside its provider`);
      return handlers;
    },
  };
}
