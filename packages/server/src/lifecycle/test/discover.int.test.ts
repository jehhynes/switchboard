import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { serverRecordPath, switchboardFolderOf } from '@switchboard/core/folders/paths';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordedServerPid } from '../discover.js';
import { tempHome } from '../../test/helpers.js';

let home: string;
let remove: () => void;

beforeEach(() => {
  ({ home, remove } = tempHome());
  mkdirSync(switchboardFolderOf(home), { recursive: true });
});

afterEach(() => remove());

function write(record: object): void {
  writeFileSync(serverRecordPath(home), JSON.stringify(record));
}

describe('recordedServerPid', () => {
  it('is the recorded pid while that process runs, else null', () => {
    const record = { protocol: 1, version: '0.1.0', build: 'b1', configDir: 'C:/cfg', execPath: '', port: 1, token: 't', pid: process.pid, startedAt: 'now' };

    expect(recordedServerPid(home)).toBeNull();

    write(record);
    expect(recordedServerPid(home)).toBe(process.pid);

    const exited = spawnSync(process.execPath, ['-e', '']).pid!;

    write({ ...record, pid: exited });
    expect(recordedServerPid(home)).toBeNull();
  });
});
