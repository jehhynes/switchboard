/**
 * Log levels (architecture.md § Web page, Server log lines): error, something failed and needs the operator; warn, something degraded or was skipped but
 * Volant Code carried on; info, an event worth seeing; debug, timing and internals, hidden on the page by default.
 */
export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

/** A warning logged once until `recovered` says it stopped, as the server log's `RepeatedLog` does. */
export interface RepeatedWarnings {
  warn(key: string, line: string): void;
  recovered(key: string, line: string): void;
}
