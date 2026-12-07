export const pinned: boolean;
export const fonts: string[];
export const pinArgs: string[];
export function pinPage(send: (method: string, params?: object) => Promise<any>): Promise<void>;
export interface Loads {
  loading(): string[];
  started(): number;
}
export function trackLoads(send: (method: string, params?: object) => Promise<any>, socket: Pick<EventTarget, 'addEventListener'>): Promise<Loads | undefined>;
export function settle(evaluate: (expression: string) => Promise<any>, loads?: Loads): Promise<{ ms: number; still: boolean; loading: string[] } | undefined>;
