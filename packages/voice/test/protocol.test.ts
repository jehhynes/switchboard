import { describe, expect, it } from 'vitest';
import { parseHubMessage } from '../src/protocol.js';
import { parseRemote } from '../src/repo.js';

describe('parseRemote', () => {
  it('reads owner and name from https, ssh and scp-style remotes, and nothing from a local path', () => {
    expect(parseRemote('https://github.com/Acme/Widgets.git')).toBe('acme/widgets');
    expect(parseRemote('ssh://git@github.com/acme/app/')).toBe('acme/app');
    expect(parseRemote('git@github.com:acme/app.git')).toBe('acme/app');
    expect(parseRemote('D:/git/app')).toBeNull();
    expect(parseRemote('https://example.com')).toBeNull();
  });
});

describe('voice protocol', () => {
  it('reads the dictation messages and a target\'s repository, and refuses malformed ones', () => {
    expect(parseHubMessage('{"type":"mic","on":true}')).toEqual({ type: 'mic', on: true });
    expect(parseHubMessage('{"type":"mic","on":true,"restore":true}')).toEqual({ type: 'mic', on: true, restore: true });
    expect(parseHubMessage('{"type":"mic","on":true,"restore":false}')).toEqual({ type: 'mic', on: true });
    expect(parseHubMessage('{"type":"mic","on":true,"restore":1}')).toEqual({ error: 'Invalid mic message.' });
    expect(parseHubMessage('{"type":"typing","on":false}')).toEqual({ type: 'typing', on: false });
    expect(parseHubMessage('{"type":"typing","on":true,"listen":true}')).toEqual({ type: 'typing', on: true, listen: true });
    expect(parseHubMessage('{"type":"typing","on":true,"listen":false}')).toEqual({ type: 'typing', on: true });
    expect(parseHubMessage('{"type":"typing","on":true,"listen":1}')).toEqual({ error: 'Invalid typing message.' });
    expect(parseHubMessage('{"type":"mic","on":"yes"}')).toEqual({ error: 'Invalid mic message.' });
    expect(parseHubMessage('{"type":"context","sessionId":"s1","lastReply":"Done."}')).toEqual({ type: 'context', sessionId: 's1', lastReply: 'Done.' });
    expect(parseHubMessage('{"type":"context","sessionId":"","lastReply":"Done."}')).toEqual({ error: 'Invalid context message.' });
    expect(parseHubMessage('{"type":"heard","heard":"a llama","meant":"Ollama"}')).toEqual({ type: 'heard', heard: 'a llama', meant: 'Ollama' });
    expect(parseHubMessage('{"type":"heard","heard":" ","meant":"Ollama"}')).toEqual({ error: 'Invalid heard message.' });
    expect(parseHubMessage('{"type":"enroll","action":"start"}')).toEqual({ type: 'enroll', action: 'start' });
    expect(parseHubMessage('{"type":"enroll","action":"finish"}')).toEqual({ error: 'Invalid enroll message.' });
    expect(parseHubMessage('{"type":"targets","targets":[{"sessionId":"s1","workItemId":1,"repo":"acme/app"},{"sessionId":"s2","workItemId":2}],"focus":null}')).toEqual({
      type: 'targets',
      targets: [
        { sessionId: 's1', workItemId: 1, repo: 'acme/app' },
        { sessionId: 's2', workItemId: 2, repo: null },
      ],
      focus: null,
    });
    expect(parseHubMessage('{"type":"targets","targets":[{"sessionId":"s1","workItemId":1,"repo":5}],"focus":null}')).toEqual({ error: 'Invalid targets message.' });
  });

  it('reads a focus on a window, and refuses another kind', () => {
    expect(parseHubMessage('{"type":"targets","targets":[{"sessionId":"s1","workItemId":1}],"focus":{"sessionId":"s1","via":"window"}}')).toEqual({
      type: 'targets',
      targets: [{ sessionId: 's1', workItemId: 1, repo: null }],
      focus: { sessionId: 's1', via: 'window' },
    });
    expect(parseHubMessage('{"type":"targets","targets":[],"focus":{"sessionId":"s1","via":"terminal"}}')).toEqual({ error: 'Invalid targets message.' });
    expect(parseHubMessage('{"type":"targets","targets":[],"focus":{"sessionId":"s1","via":"tab"}}')).toEqual({ error: 'Invalid targets message.' });
  });

  it('refuses the speech and alert messages of the earlier protocol as unknown', () => {
    for (const type of ['speak', 'cancel', 'stop', 'earcon', 'alert', 'alert-cancel', 'phone-played']) {
      expect(parseHubMessage(JSON.stringify({ type }))).toEqual({ error: `Unknown message type "${type}".` });
    }
  });
});
