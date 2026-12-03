/** Returning true keeps Chrome's response channel open for an asynchronous answer. */
export type MessageHandler<Sender> = (message: unknown, sender: Sender, respond: (answer: unknown) => void) => boolean;
export type MessageHandlers<Sender> = Readonly<Record<string, MessageHandler<Sender>>>;

/** Each transport registers one listener, with its complete table, during the worker's first turn. */
export function messageListener<Sender>(handlers: MessageHandlers<Sender>, fallback?: MessageHandler<Sender>): MessageHandler<Sender> {
  return (message, sender, respond) => {
    const type = (message as { type?: unknown } | null)?.type;
    const handler = typeof type === 'string' && Object.hasOwn(handlers, type) ? handlers[type] : fallback;

    return handler?.(message, sender, respond) ?? false;
  };
}
