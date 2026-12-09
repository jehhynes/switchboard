export function checkWait<T>(step: string, run: (signal: AbortSignal) => Promise<T>): Promise<T>;
