import { describe, expect, it } from 'vitest';
import { processesUnder } from '../../../tools/test-processes.mjs';
import type { TestProcess } from '../../../tools/test-processes.mjs';

const RUN = 'C:\\Users\\ada\\AppData\\Local\\Temp\\switchboard-tests\\run-1-abc';

describe('processesUnder', () => {
  it('finds the processes whose command line names the folder or a path in it, in either slash and any case on Windows', () => {
    const all: TestProcess[] = [
      { pid: 10, parent: 1, command: `"C:\\Program Files\\nodejs\\node.exe" D:\\checkout\\holder\\dist\\main.js --switchboard-folder=${RUN}\\holder-x --build=test-build` },
      { pid: 11, parent: 1, command: 'node C:/users/ada/appdata/local/temp/switchboard-tests/run-1-abc/server.js start' },
      { pid: 12, parent: 1, command: `node D:\\checkout\\server.js start "--home=${RUN}"` },
      { pid: 13, parent: 1, command: `node D:\\checkout\\server.js --home=${RUN}` },
      // Another run's folder, whose name only starts with this one's.
      { pid: 20, parent: 1, command: `node main.js --switchboard-folder=${RUN}d\\holder-x` },
      // The same folder's path inside another folder's.
      { pid: 22, parent: 1, command: `node D:\\other\\Users\\ada\\AppData\\Local\\Temp\\switchboard-tests\\run-1-abc\\holder.js` },
      { pid: 23, parent: 1, command: 'node /srv/C:/Users/ada/AppData/Local/Temp/switchboard-tests/run-1-abc/holder.js' },
      { pid: 21, parent: 1, command: 'node C:\\Users\\ada\\.switchboard\\holder\\0123\\holder.js --switchboard-folder=C:\\Users\\ada\\.switchboard' },
    ];

    expect(processesUnder([RUN], all, 'win32').map((entry) => entry.pid)).toEqual([10, 11, 12, 13]);
    expect(processesUnder([`${RUN}\\`], all, 'win32').map((entry) => entry.pid)).toEqual([10, 11, 12, 13]);
  });

  it('compares case on Linux and macOS, and takes the folder only as a whole path, not inside another one', () => {
    const all: TestProcess[] = [
      { pid: 10, parent: 1, command: 'node main.js --switchboard-folder=/tmp/switchboard-tests/run-1-abc/holder-x' },
      { pid: 11, parent: 1, command: 'node main.js --switchboard-folder=/tmp/switchboard-tests/RUN-1-ABC/holder-x' },
      { pid: 12, parent: 1, command: 'node /srv/tmp/switchboard-tests/run-1-abc/holder.js' },
      { pid: 13, parent: 1, command: 'git -C /tmp/switchboard-tests/run-1-abc/repo status' },
    ];

    expect(processesUnder(['/tmp/switchboard-tests/run-1-abc'], all, 'linux').map((entry) => entry.pid)).toEqual([10, 13]);
  });

  it('adds the descendants of a found process, such as the programs a holder runs, but not a process that started before its parent', () => {
    const all: TestProcess[] = [
      { pid: 10, parent: 1, command: `node main.js --switchboard-folder=${RUN}\\holder-x`, started: 100 },
      { pid: 30, parent: 10, command: 'conhost.exe 0x4', started: 101 },
      { pid: 31, parent: 30, command: "node -e setInterval(() => {}, 1000)", started: 102 },
      // A process whose parent ended long ago, before the holder reused its id.
      { pid: 40, parent: 10, command: 'C:\\Windows\\explorer.exe', started: 50 },
      { pid: 41, parent: 2, command: 'node -e 1', started: 103 },
    ];

    expect(processesUnder([RUN], all, 'win32').map((entry) => entry.pid).sort()).toEqual([10, 30, 31]);
  });

  it('never answers this process, and finds nothing for no folders', () => {
    const all: TestProcess[] = [{ pid: process.pid, parent: 1, command: `node vitest.mjs ${RUN}\\x` }];

    expect(processesUnder([RUN], all, 'win32')).toEqual([]);
    expect(processesUnder([], [{ pid: 10, parent: 1, command: `node ${RUN}\\x` }], 'win32')).toEqual([]);
  });

  it('excludes marked reporters and their descendants while keeping ordinary processes', () => {
    const all: TestProcess[] = [
      { pid: 10, parent: 1, command: `node app.js ${RUN} switchboard-test-process-reporter`, started: 100 },
      { pid: 11, parent: 1, command: `switchboard-test-process-reporter-other ${RUN}`, started: 100 },
      { pid: 20, parent: 10, command: `"switchboard-test-process-reporter" reporter.mjs 10 ${RUN}\\nested`, started: 102 },
      { pid: 21, parent: 20, command: `pwsh -File ${RUN}\\query.ps1`, started: 103 },
      { pid: 22, parent: 21, command: 'conhost.exe 0x4', started: 104 },
      { pid: 23, parent: 20, command: `node ${RUN}\\app.js`, started: 101 },
    ];

    expect(processesUnder([RUN], all, 'win32').map((entry) => entry.pid)).toEqual([10, 11, 23]);
  });
});
