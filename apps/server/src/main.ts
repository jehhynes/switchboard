import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { answers, serverBundlePath, serverLogPath, lockAddress, logLine, reportTools, reportUsage, switchboardFolderOf, usageLine } from '@switchboard/core';
import { githubCodeHost, githubPlugin } from '@switchboard/github';
import { zohoPlugin } from '@switchboard/zoho';
import type { SourcePlugin, LogLevel } from '@switchboard/core';
import { linkKindRegistry } from '@switchboard/core/linkKinds';
import { githubLinkKinds } from '@switchboard/github/links';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { ATTACH_TIMEOUT_MS, BUILT_IN_ACTIONS, BUILT_IN_PROVIDERS, buildOf, installRelease, isBuildFolder, loadConfigFolder, reportReady, runConfig, startSuccessor, bundleHome, killProcessTree, connectHolder, currentHolderBuild, createServerApp, dropColourOverrides, logWriter, findServer, gitBashRoot, handledBody, holdSupervisorLock, ServerSupervisor, isSnapshotWorker, pendingHandover, postToServer, readStopped, recordedServerPid, registerTitle, reportBody, runAttach, runHolder, runAutostart, runSnapshotWorker, runServer, START_FLAGS, START_WAIT_MS, startDetached, STOP_EXIT_MS, stopServer, stopSupervisor, supervisorAddress, supervisorOffPath, ticketBody, workActionRegistry } from '@switchboard/server';

declare const __SWITCHBOARD_VERSION__: string | undefined;

/** The esbuild builds (apps/server/carried.cjs) define the version; the plain tsc build used by spawn tests does not. */
const VERSION = typeof __SWITCHBOARD_VERSION__ === 'string' ? __SWITCHBOARD_VERSION__ : '0.0.0-dev';

const BUILT_IN_PLUGINS: readonly SourcePlugin[] = [githubPlugin, zohoPlugin];

const REPORT_TIMEOUT_MS = 10_000;
/** Longer than the server's Claude roster read, 15 seconds, which a registration waits for. */
const REGISTER_TIMEOUT_MS = 30_000;

/** The report tools the `report` command parses (PRD R23). */
const REPORT_TOOLS = reportTools();

/**
 * The variables the providers name that this command's environment sets, which the server passes to the reporting session's provider, so it tells
 * the copy that runs the command (PRD R78, R81).
 */
function callerEnvironment(): Record<string, string> {
  const names = BUILT_IN_PROVIDERS.flatMap(([, provider]) => provider.environment ?? []);

  return Object.fromEntries(names.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
}

/**
 * Posts a session command to the running server, and when the server answers 503 because it is handing over to a new build, which it does before
 * handling the command, posts it again to the server that takes over, until `timeoutMs` has passed (architecture.md § Server lifecycle). Null when no
 * server answers.
 */
async function postCommand(home: string, path: string, body: unknown, timeoutMs: number): Promise<Awaited<ReturnType<typeof postToServer>>> {
  const deadline = Date.now() + timeoutMs;
  let server = await findServer(home, timeoutMs);

  for (;;) {
    const reply = server === null ? null : await postToServer(server, path, body, Math.max(1000, deadline - Date.now()));

    if (server === null || reply === null || reply.status !== 503) {
      return reply;
    }

    const restarting = server.token;

    server = null;

    while (server === null) {
      if (Date.now() > deadline) {
        return reply;
      }

      await new Promise((done) => setTimeout(done, 250));

      const next = await findServer(home);

      server = next !== null && next.token !== restarting ? next : null;
    }
  }
}

/** Why the server took no command: the process `server.json` names runs but the server did not answer, or none runs. */
function noServer(home: string): string {
  const pid = recordedServerPid(home);

  return pid === null ? 'The Switchboard server is not running' : `The Switchboard server (pid ${pid}) did not answer`;
}

function flag(argv: readonly string[], name: string): string | null {
  const match = argv.find((argument) => argument === `--${name}` || argument.startsWith(`--${name}=`));

  if (match === undefined) {
    return null;
  }

  return match.includes('=') ? match.slice(match.indexOf('=') + 1) : '';
}

/**
 * Moves the session's ad-hoc work item onto a source's ticket and prints its key and the session's report contract (PRD R83). The usage text
 * does not name it, so only a skill the operator invokes runs it. Exit codes as for a report.
 */
async function ticket(home: string, argv: readonly string[]): Promise<number> {
  const body = ticketBody(argv, REPORT_TOOLS);

  if (body === null) {
    process.stderr.write(`Usage: ${usageLine('ticket', REPORT_TOOLS.get('ticket')!)}\n`);
    return 1;
  }

  const reply = await postCommand(home, '/ticket', { ...body, environment: callerEnvironment() }, REPORT_TIMEOUT_MS);

  if (reply === null) {
    process.stderr.write(`${noServer(home)}; run the command again, which answers the contract of a work item it moved.\n`);
    return 2;
  }

  if (reply.status !== 200) {
    process.stderr.write(`Refused: ${reply.error ?? `status ${reply.status}`}\n`);
    return reply.status === 400 ? 1 : 3;
  }

  const { key, contract } = reply.body as { key: string; contract: string };

  process.stdout.write(`Moved to ${key}. Follow this report contract from now on, in place of any earlier one.\n\n${contract}\n`);
  return 0;
}

/** Exit codes: 0 recorded, 1 usage, 2 no server, 3 refused (architecture.md § Session reports). */
async function report(home: string, argv: readonly string[]): Promise<number> {
  if (argv[0] === 'handled') {
    const body = handledBody(argv, REPORT_TOOLS);
    if (body === null) {
      process.stderr.write(`Usage: ${usageLine('handled', REPORT_TOOLS.get('handled')!)}\n`);
      return 1;
    }
    const reply = await postCommand(home, '/handled', { ...body, environment: callerEnvironment() }, REPORT_TIMEOUT_MS);
    if (reply === null) { process.stderr.write(`${noServer(home)}.\n`); return 2; }
    if (reply.status !== 200) { process.stderr.write(`Refused: ${reply.error ?? reply.status}\n`); return reply.status === 400 ? 1 : 3; }
    process.stdout.write(`${JSON.stringify(reply.body)}\n`);
    return 0;
  }
  if (argv[0] === 'ticket') {
    return ticket(home, argv);
  }

  const body = reportBody(argv, gitBashRoot(process.env), REPORT_TOOLS);

  if (body === null) {
    process.stderr.write(reportUsage(REPORT_TOOLS));
    return 1;
  }

  // The session's provider tells the reporting copy by its variables, so the server can refuse a copy a fork retired (PRD R78).
  const reply = await postCommand(home, '/report', { ...body, environment: callerEnvironment() }, REPORT_TIMEOUT_MS);

  if (reply === null) {
    process.stderr.write(`${noServer(home)}, so the report was not recorded.\n`);
    return 2;
  }

  if (reply.status !== 200) {
    process.stderr.write(`Refused: ${reply.error ?? `status ${reply.status}`}\n`);
    return reply.status === 400 ? 1 : 3;
  }

  process.stdout.write('recorded\n');
  return 0;
}

/**
 * Registers the session that runs the command, which a provider finds by the command's variables, as a work item and prints its report contract
 * (PRD R81). The usage text of `report` does not name it, so only the skill the operator invokes runs it. Exit codes as for a report.
 */
async function register(home: string, argv: readonly string[]): Promise<number> {
  const title = registerTitle(argv);

  if (title === null) {
    process.stderr.write('Usage: register --title <text>\n');
    return 1;
  }

  const reply = await postCommand(home, '/register', { environment: callerEnvironment(), title }, REGISTER_TIMEOUT_MS);

  if (reply === null) {
    process.stderr.write(`${noServer(home)}; run the command again, which answers the contract of a session it registered.\n`);
    return 2;
  }

  if (reply.status !== 200) {
    process.stderr.write(`Refused: ${reply.error ?? `status ${reply.status}`}\n`);
    return reply.status === 400 ? 1 : 3;
  }

  const { key, contract, already } = reply.body as { key: string; contract: string; already: boolean };

  process.stdout.write(`${already ? 'Already registered' : 'Registered'} as ${key}.\n\n${contract}\n`);
  return 0;
}

/** Attaches this terminal to a Code Mode session until input ends (architecture.md § Attach client). Exit codes: 0 done, 1 usage. */
function attach(home: string, argv: readonly string[]): Promise<number> {
  if (argv.length !== 1 || argv[0] === '') {
    process.stderr.write('Usage: attach <session ID>\n');
    return Promise.resolve(1);
  }

  const stdin = process.stdin;

  stdin.setEncoding('utf8');

  return runAttach({
    sessionId: argv[0]!,
    post: async (body) => {
      const server = await findServer(home);
      const reply = server === null ? null : await postToServer(server, '/attach', body, ATTACH_TIMEOUT_MS);

      return reply ?? `${noServer(home)}.`;
    },
    size: () => ({ cols: process.stdout.columns || 120, rows: process.stdout.rows || 40 }),
    write: (text) => process.stdout.write(text),
    raw: (on) => {
      if (stdin.isTTY) {
        stdin.setRawMode(on);
      }
    },
    onInput: (listener) => stdin.on('data', listener),
    onResize: (listener) => process.stdout.on('resize', listener),
    onEnd: (listener) => stdin.on('end', listener),
  });
}

/** Lists or stops held sessions (architecture.md § Visibility of held sessions). Exit codes as `runHolder`'s. */
function holder(home: string, argv: readonly string[]): Promise<number> {
  return runHolder(argv, {
    post: async (path, body) => {
      const server = await findServer(home, REPORT_TIMEOUT_MS);
      // A stop waits for the holder's kill, which answers within 15 seconds.
      const reply = server === null ? null : await postToServer(server, path, body, REGISTER_TIMEOUT_MS);

      return reply ?? noServer(home);
    },
    holder: () => connectHolder(switchboardFolderOf(home)),
    installed: () => currentHolderBuild(switchboardFolderOf(home)),
    now: () => Date.now(),
    alive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // EPERM: it runs, under another user.
        return (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    },
    killTree: (pid) => killProcessTree(pid),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}

/**
 * Prints a one-time link to the web page; with `pair`, a pairing link and code for another device; with `devices`, the signed-in devices; with
 * `revoke`, signs every device out, or with an ID that one (architecture.md § Web page, § Remote access). Exit codes: 0 done, 2 no server, 3 refused.
 */
async function web(home: string, rest: readonly string[]): Promise<number> {
  const words = rest.filter((argument) => !argument.startsWith('--'));
  const [verb = 'link', id] = words;
  const known = verb === 'link' ? words.length === 0 : verb === 'revoke' ? words.length <= 2 : (verb === 'pair' || verb === 'devices') && words.length === 1;

  if (!known) {
    process.stderr.write(`Usage: server.js web [pair | devices | revoke [<device ID>]]\n`);
    return 1;
  }

  const route = verb === 'link' ? '/page/link' : `/page/${verb}`;
  const server = await findServer(home, REPORT_TIMEOUT_MS);
  const reply = server === null ? null : await postToServer(server, route, verb === 'revoke' && id !== undefined ? { id } : {}, REPORT_TIMEOUT_MS);

  if (reply === null) {
    process.stderr.write(`${noServer(home)}.\n`);
    return 2;
  }

  const body = (reply.body ?? {}) as Record<string, unknown>;

  if (reply.status !== 200) {
    process.stderr.write(`Refused: ${typeof body['error'] === 'string' ? body['error'] : (reply.error ?? `status ${reply.status}`)}\n`);
    return 3;
  }

  if (verb === 'revoke') {
    process.stdout.write(id !== undefined ? `Signed out device ${id}.\n` : `Signed out every browser (${String(body['revoked'])} sign-ins). Open a new link to use the web page again.\n`);
    return 0;
  }

  if (verb === 'pair') {
    process.stdout.write(`Open this link on the device within five minutes; it works once:\n${String(body['url'])}\nOr open https://${String(body['host'])}/ on the device and type the code ${String(body['code'])}.\n`);
    return 0;
  }

  if (verb === 'devices') {
    const devices = Array.isArray(body['devices']) ? (body['devices'] as Array<{ id: string; label: string; host: string | null; login: string | null; usedAt: number }>) : [];

    process.stdout.write(
      devices.length === 0
        ? 'No device is signed in.\n'
        : devices.map((one) => `${one.id}  ${one.label || 'Unknown device'}  ${one.host === null ? 'this computer' : `${one.host} as ${String(one.login)}`}  last used ${new Date(one.usedAt).toLocaleString()}\n`).join(''),
    );
    return 0;
  }

  const url = body['url'];

  if (typeof url !== 'string') {
    process.stderr.write(`Refused: status ${reply.status}\n`);
    return 3;
  }

  const notice = body['notice'];

  if (typeof notice === 'string') {
    process.stderr.write(`${notice}\n`);
  }

  process.stdout.write(`Open this link in a browser on this machine within two minutes; it works once:\n${url}\n`);
  return 0;
}

/**
 * Installs the release a build folder carries into the Switchboard folder (architecture.md § Server lifecycle): the running server restarts onto the server bundle
 * once quiet, and `--wait` waits for that, as `server.js restart` does. Run as `apps/server/dist/install/server.js install` (`npm run install-local`).
 * Exit codes: 0 installed, 1 usage or not a build folder, 3 the release incomplete or not installed, leaving the installed server bundle, or the
 * config folder not imported, 4 with `--wait`, the server not restarted within 60 seconds.
 */
async function install(home: string, rest: readonly string[], bundle: string | undefined): Promise<number> {
  const dist = bundle === undefined ? null : dirname(resolve(bundle));

  if (rest.some((argument) => argument !== '--wait') || dist === null) {
    process.stderr.write('Usage: <build folder>/server.js install [--wait] [--home=<dir>]\n');
    return 1;
  }

  if (!isBuildFolder(dist) || resolve(dist, 'server.js') === resolve(serverBundlePath(home))) {
    process.stderr.write(`Run the server.js of a Switchboard build folder, such as apps/server/dist/install; ${dist} carries no release manifest.\n`);
    return 1;
  }

  // Found before the bundle is replaced: once it is, the server can restart onto it by itself, and then no server answers for a moment.
  const running = await findServer(home);
  const installed = await installRelease(dist, home);

  if ('error' in installed) {
    process.stderr.write(`${installed.error}\nThe installed server bundle is unchanged.\n`);
    return 3;
  }

  const build = buildOf(serverBundlePath(home));

  process.stdout.write(`${installed.server ? 'Installed' : 'Already installed:'} server build ${build} in ${serverBundlePath(home)}.\n`);

  // The installed server starts on config.json's folder, so import it now (architecture.md § Config folder).
  // A running server's folder is what a window or a login entry chose, and its restart onto this build reads config.json.
  const loaded = loadConfigFolder(configDeps(home), null, { running: running?.configDir ?? null });

  if ('error' in loaded) {
    process.stderr.write(`${loaded.error}.\n`);
  } else {
    for (const notice of loaded.notices) {
      process.stderr.write(`${notice}\n`);
    }

    process.stdout.write(`Config folder: ${loaded.dir}.\n`);
  }

  const failed = 'error' in loaded ? 3 : 0;

  if (running === null || running.build === build) {
    return failed;
  }

  if (!rest.includes('--wait')) {
    process.stdout.write(`The running server (pid ${running.pid}, build ${running.build}) restarts onto it once it is quiet; server.js restart waits for that.\n`);
    return failed;
  }

  process.stdout.write(`The running server (pid ${running.pid}, build ${running.build}) restarts onto it once it is quiet; waiting for that.\n`);

  // Asking reports what the restart waits for, and tries again a build whose successor failed. The server may already be handing over, having seen
  // the new bundle itself, and then refuses or does not answer; the wait below covers that too.
  const reply = await postToServer(running, '/restart', {}, REPORT_TIMEOUT_MS);
  const waiting = reply?.status === 200 ? (reply.body as { waiting: string | null }).waiting : null;

  if (waiting !== null) {
    process.stdout.write(`It waits until it is quiet: ${waiting}.\n`);
  }

  const found = await newServer(home, running.token);

  if (found === null) {
    process.stderr.write(`The server has not restarted within ${RESTART_WAIT_MS / 1000} seconds; it restarts once it is quiet. See ${serverLogPath(home)}.\n`);
    return 4;
  }

  process.stdout.write(`Restarted: pid ${found.pid}, build ${found.build}.\n`);
  return failed;
}

/** How long `server.js restart` waits for the new server. */
const RESTART_WAIT_MS = 60_000;

/** The server that took over from the server with `token`, within `server.js restart`'s wait, or null. */
async function newServer(home: string, token: string): Promise<Awaited<ReturnType<typeof findServer>>> {
  for (const deadline = Date.now() + RESTART_WAIT_MS; Date.now() < deadline; ) {
    await new Promise((done) => setTimeout(done, 250));

    const found = await findServer(home);

    if (found !== null && found.token !== token) {
      return found;
    }
  }

  return null;
}

/**
 * Restarts the running server onto the installed bundle once it is quiet, and waits for the new server (architecture.md § Server lifecycle). Exit codes: 0
 * restarted, 1 usage, 2 no server, 3 refused, 4 not restarted within 60 seconds.
 */
async function restart(home: string, rest: readonly string[]): Promise<number> {
  if (rest.length > 0) {
    process.stderr.write('Usage: server.js restart\n');
    return 1;
  }

  const server = await findServer(home, REPORT_TIMEOUT_MS);
  const reply = server === null ? null : await postToServer(server, '/restart', {}, REPORT_TIMEOUT_MS);

  if (server === null || reply === null) {
    process.stderr.write(`${noServer(home)}.\n`);
    return 2;
  }

  if (reply.status !== 200) {
    process.stderr.write(`Refused: ${reply.error ?? `status ${reply.status}`}\n`);
    return 3;
  }

  const { installed, waiting } = reply.body as { installed: string; waiting: string | null };

  process.stdout.write(`Restarting the server (pid ${server.pid}, build ${server.build}) onto build ${installed}${waiting === null ? '' : `; it waits until it is quiet: ${waiting}`}.\n`);

  const found = await newServer(home, server.token);

  if (found !== null) {
    process.stdout.write(`Restarted: pid ${found.pid}, build ${found.build}.\n`);
    return 0;
  }

  process.stderr.write(`The server has not restarted within ${RESTART_WAIT_MS / 1000} seconds; it restarts once it is quiet. See ${serverLogPath(home)}.\n`);
  return 4;
}

const START_USAGE = `Usage: server.js start [--config=<dir>] [--no-wait] [${START_FLAGS.filter((name) => name !== 'config').map((name) => `--${name}=<value>`).join('] [')}]\n`;

/**
 * Starts the installed server detached, when none runs for the Switchboard folder, with the runtime that runs this command, and waits for it (architecture.md
 * § Server lifecycle); `--no-wait`, for a login start or a link, returns once it is started. Exit codes: 0 running or started, 1 usage or no
 * installed server, 4 not started.
 */
async function start(home: string, rest: readonly string[]): Promise<number> {
  const passed = rest.filter((argument) => argument !== '--no-wait');

  if (passed.some((argument) => !(START_FLAGS as readonly string[]).some((name) => argument.startsWith(`--${name}=`)))) {
    process.stderr.write(START_USAGE);
    return 1;
  }

  const running = await findServer(home);

  if (running !== null) {
    process.stdout.write(`The server is already running: pid ${running.pid}, build ${running.build}, config folder ${running.configDir}.\n`);
    return 0;
  }

  const bundle = serverBundlePath(home);

  if (!existsSync(bundle)) {
    process.stderr.write(`No server is installed in ${bundle}; run npm run install-local in the repository, or server.js install from a build folder, first.\n`);
    return 1;
  }

  const loaded = loadConfigFolder(configDeps(home), flag(passed, 'config'));

  if ('error' in loaded) {
    process.stderr.write(`Not starting: ${loaded.error}.\n`);
    return 1;
  }

  for (const notice of loaded.notices) {
    process.stderr.write(`${notice}\n`);
  }

  const configDir = loaded.dir;
  const rotate = !(await answers(lockAddress(home)));
  const child = startDetached(process.execPath, bundle, home, [`--home=${home}`, `--config=${configDir}`, ...passed.filter((argument) => !argument.startsWith('--config='))], { rotate });

  if (rest.includes('--no-wait')) {
    process.stdout.write(`Starting the server (pid ${child.pid}); its output goes to ${serverLogPath(home)}.\n`);
    return 0;
  }

  const ended: { code: number | null } = { code: null };

  child.on('exit', (code) => (ended.code = code ?? 1));
  child.on('error', () => (ended.code = 1));

  for (const deadline = Date.now() + START_WAIT_MS; Date.now() < deadline; ) {
    await new Promise((done) => setTimeout(done, 100));

    const found = await findServer(home);

    if (found !== null) {
      process.stdout.write(`Started the server: pid ${found.pid}, build ${found.build}, config folder ${found.configDir}.\n`);
      return 0;
    }

    if (ended.code !== null) {
      process.stderr.write(`The server exited with code ${ended.code}; see ${serverLogPath(home)}.\n`);
      return 4;
    }
  }

  process.stderr.write(`The server did not start within ${START_WAIT_MS / 1000} seconds; see ${serverLogPath(home)}.\n`);
  return 4;
}

/** Runs `server.js autostart` with the real registry or desktop entries (architecture.md § Server lifecycle). */
async function autostart(home: string, rest: readonly string[]): Promise<number> {
  return runAutostart(rest, {
    platform: process.platform,
    osHome: homedir(),
    env: process.env,
    run: (command, args) =>
      new Promise((done) =>
        execFile(command, args, { windowsHide: true, timeout: 15_000 }, (error, stdout, stderr) =>
          done({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, stdout: `${stdout}${stderr}` }),
        ),
      ),
    home: resolve(home),
    runtime: process.execPath,
    electron: process.versions['electron'] !== undefined,
    bundle: serverBundlePath(home),
    configDir: async (persist) => {
      const loaded = loadConfigFolder(configDeps(home), null, { persist, running: (await findServer(home))?.configDir ?? null });

      return 'error' in loaded ? loaded : loaded.dir;
    },
    supervisorRunning: answers,
    stopSupervisor: async (address) => {
      // The step names this Switchboard folder's supervisor address; the request goes there with this Switchboard folder's token.
      const stopped = address === supervisorAddress(home) ? await stopSupervisor(home) : false;

      // Task Scheduler counts the task as running until wscript.exe, which waits for the supervisor, has exited too, and ignores a run meanwhile.
      if (stopped && process.platform === 'win32') {
        await new Promise((done) => setTimeout(done, 1_000));
      }

      return stopped;
    },
    exists: existsSync,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}

function configDeps(home: string): { home: string; osHome: string; platform: NodeJS.Platform; env: NodeJS.ProcessEnv } {
  return { home: resolve(home), osHome: homedir(), platform: process.platform, env: process.env };
}

/** Shows or sets the config folder in config.json (architecture.md § Config folder). Exit codes as `runConfig`'s. */
function config(home: string, rest: readonly string[]): Promise<number> {
  return runConfig(rest, {
    ...configDeps(home),
    running: async () => (await findServer(home))?.configDir ?? null,
    restart: () => restart(home, []),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}

const SUPERVISE_USAGE = `Usage: server.js supervise [--config=<dir>] [--grace-ms=<ms>] [--check-ms=<ms>] [--restart-delay-ms=<ms>] [${START_FLAGS.filter((name) => name !== 'config').map((name) => `--${name}=<value>`).join('] [')}]\n`;

/**
 * Runs the supervisor that the autostart task or unit starts: it starts the installed server again, with this runtime and the config folder `--config`
 * names, else the one config.json names (architecture.md § Config folder), when the server has gone without `server.js --stop` (architecture.md § Server lifecycle), passing on the serving flags as `server.js start` does. It logs to the server log. Exit codes: 0 asked to stop or another
 * supervisor runs, 1 usage or an Electron runtime.
 */
async function supervise(home: string, rest: readonly string[]): Promise<number> {
  const known = [...START_FLAGS, 'grace-ms', 'check-ms', 'restart-delay-ms'];
  const passed = rest.filter((argument) => (START_FLAGS as readonly string[]).some((name) => name !== 'config' && argument.startsWith(`--${name}=`)));
  const named = flag(rest, 'config') || null;

  if (rest.some((argument) => !known.some((name) => argument.startsWith(`--${name}=`))) || [flag(rest, 'grace-ms'), flag(rest, 'check-ms'), flag(rest, 'restart-delay-ms')].some((value) => value !== null && !/^\d+$/.test(value))) {
    process.stderr.write(SUPERVISE_USAGE);
    return 1;
  }

  if (process.platform !== 'win32' && process.platform !== 'linux') {
    process.stderr.write(`server.js supervise works on Windows and Linux, not ${process.platform}.\n`);
    return 1;
  }

  if (process.versions['electron'] !== undefined) {
    process.stderr.write('Run server.js supervise with Node.js, so the servers it starts do not run on an Electron runtime such as VS Code\'s.\n');
    return 1;
  }

  const bundle = serverBundlePath(home);
  // Without --config the server reads config.json each time it starts, so server.js config set holds for the servers this starts too.
  const configArgs = named === null ? [] : [`--config=${resolve(named)}`];
  const log = (line: string, level: LogLevel = 'info'): void => {
    try {
      appendFileSync(serverLogPath(home), logLine(new Date(), level, `supervisor: ${line}`));
    } catch {
      // A log that cannot be written must not stop the supervisor.
    }
  };
  const grace = flag(rest, 'grace-ms');
  const check = flag(rest, 'check-ms');
  const restartDelay = flag(rest, 'restart-delay-ms');
  const supervisor = new ServerSupervisor({
    serverLocked: () => answers(lockAddress(home)),
    handover: () => pendingHandover(home) !== null,
    stopped: () => readStopped(home),
    start: () => {
      if (!existsSync(bundle)) {
        return `no server is installed in ${bundle}`;
      }

      try {
        // The supervisor starts a server only once it found the server lock free.
        startDetached(process.execPath, bundle, home, [`--home=${home}`, ...configArgs, ...passed], { rotate: true }).on('error', (error) => log(`the server did not start: ${error.message}`, 'warn'));
        return null;
      } catch (error) {
        return String(error);
      }
    },
    now: Date.now,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    log,
    ...(grace === null ? {} : { graceMs: Number(grace) }),
    ...(check === null ? {} : { checkMs: Number(check) }),
    ...(restartDelay === null ? {} : { restartDelayMs: Number(restartDelay) }),
  });

  mkdirSync(switchboardFolderOf(home), { recursive: true });

  const lock = await holdSupervisorLock(home, () => {
    log('stopping: asked by server.js autostart');
    supervisor.stop();
  });

  if (lock === null) {
    process.stdout.write(`A supervisor is already running for this Switchboard folder on ${supervisorAddress(home)}.\n`);
    return 0;
  }

  // Checked once the lock is held, so server.js autostart off either finds this supervisor on its lock or has written the marker first.
  if (existsSync(supervisorOffPath(home))) {
    lock.close();
    log('not starting: server.js autostart off removed the supervisor; server.js autostart on turns it on again');
    process.stdout.write('server.js autostart off removed the supervisor; run server.js autostart on to turn it on again.\n');
    return 0;
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      log(`stopping: received ${signal}`);
      supervisor.stop();
    });
  }

  log(`watching the server for ${home} as pid ${process.pid}, starting it with ${named === null ? 'the config folder config.json names' : `config folder ${resolve(named)}`}`);
  await supervisor.run();
  lock.close();

  return 0;
}

/** Where the serving server's error lines go: its standard error, or server.log by path once that was rotated away (`logWriter`). */
let writeError = (text: string): void => {
  process.stderr.write(text);
};

/** Returns an exit code, or -1 to keep serving. */
async function main(argv: readonly string[]): Promise<number> {
  const bundle = process.argv[1];

  if (argv[0] === 'report' || argv[0] === 'register' || argv[0] === 'attach' || argv[0] === 'holder' || argv[0] === 'web' || argv[0] === 'restart' || argv[0] === 'install' || argv[0] === 'start' || argv[0] === 'autostart' || argv[0] === 'config' || argv[0] === 'supervise') {
    // A session runs `<home folder>/.switchboard/server.js report …`, so the bundle's location names its home folder; a build folder's bundle names none.
    const home = flag(argv, 'home') || bundleHome(bundle, homedir());
    const rest = argv.slice(1).filter((argument) => !argument.startsWith('--home'));

    const commands = { report, register, attach, holder, web, restart, start, autostart, config, supervise, install: (home: string, rest: readonly string[]) => install(home, rest, bundle) };

    return commands[argv[0] as keyof typeof commands](home, rest);
  }

  const home = flag(argv, 'home') || homedir();

  if (flag(argv, 'stop') !== null) {
    const running = await findServer(home);
    const stopped = running === null ? 'refused' : await stopServer(running);

    if (stopped === 'running') {
      process.stderr.write(`The server (pid ${running!.pid}) agreed to stop but was still running ${STOP_EXIT_MS / 1000} seconds later.\n`);
      return 1;
    }

    process.stdout.write(stopped === 'stopped' ? 'Stopped the server.\n' : 'No server is running for this Switchboard folder.\n');

    return 0;
  }

  const idle = Number(flag(argv, 'idle-ms'));
  // How long a start that finds the server lock held waits for a server to answer; shorter for tests.
  const wait = Number(flag(argv, 'wait-ms'));
  const codeModeIdle = flag(argv, 'code-mode-idle-ms');

  if (codeModeIdle !== null && !/^[1-9]\d*$/.test(codeModeIdle)) {
    process.stderr.write(`--code-mode-idle-ms takes a whole number of milliseconds above 0, not "${codeModeIdle}".\n`);

    return 1;
  }

  // --extension-port=0 serves no extension port, and --page-port=0 the web page only on the control port, for a second server such as a test's.
  const extensionPort = flag(argv, 'extension-port');
  const pagePort = flag(argv, 'page-port');

  if (pagePort !== null && !/^\d+$/.test(pagePort)) {
    process.stderr.write(`--page-port takes a port number, not "${pagePort}".\n`);

    return 1;
  }

  const takeover = flag(argv, 'takeover');

  if (takeover !== null && !/^[1-9]\d*$/.test(takeover)) {
    process.stderr.write(`--takeover takes the pid of the server to take over from, not "${takeover}".\n`);

    return 1;
  }

  // A successor's bundle has loaded, so the server it takes over from can hand over (architecture.md § Server lifecycle).
  if (takeover !== null) {
    reportReady();
  }

  const build = bundle === undefined ? 'unknown' : buildOf(bundle);
  const writeLine = logWriter(serverLogPath(home), (text) => process.stdout.write(text));
  writeError = logWriter(serverLogPath(home), (text) => process.stderr.write(text), 2);
  const log = (line: string, level: LogLevel = 'info') => writeLine(logLine(new Date(), level, line));
  const loaded = loadConfigFolder(configDeps(home), flag(argv, 'config'));

  if ('error' in loaded) {
    writeError(logLine(new Date(), 'error', `server: did not start: ${loaded.error}`));

    return 1;
  }

  for (const notice of loaded.notices) {
    log(notice);
  }

  const configDir = loaded.dir;
  const result = await runServer({ home, version: VERSION, build, configDir, log, app: () => createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, home, configDir, log, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: (sources) => [githubCodeHost(sources)], ...(codeModeIdle === null ? {} : { codeModeIdleMs: Number(codeModeIdle) }), ...(bundle === undefined ? {} : { snapshotWorker: resolve(bundle) }) }), ...(idle > 0 ? { idleMs: idle } : {}), ...(wait > 0 ? { waitMs: wait } : {}), ...(takeover === null ? {} : { takeover: Number(takeover) }), restart: { bundle: serverBundlePath(home), successor: () => startSuccessor({ execPath: process.execPath, bundle: serverBundlePath(home), args: argv, env: process.env, logPath: serverLogPath(home) }) }, ...(extensionPort === null ? {} : { browserPort: Number(extensionPort) || null }), ...(pagePort === null ? {} : { pagePort: Number(pagePort) }) });

  if ('existing' in result) {
    log(`server: a second start found the server already running on port ${result.existing.port}; it exited`, 'debug');

    return 0;
  }

  if ('refused' in result) {
    writeError(logLine(new Date(), 'warn', `server: did not start: ${result.refused}.`));

    return 1;
  }

  // Foreground runs only: a Windows process without a console receives no signals (GC M25).
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => void result.served.stop(`received ${signal}`).then(() => process.exit(0)));
  }

  return -1;
}

/** Why the server did not start, with what to do where Switchboard knows it. */
function failedStart(error: unknown): string {
  const newer = /schema version (\d+), newer than this server supports \((\d+)\)/.exec(String(error));

  return newer === null
    ? (error instanceof Error && error.stack !== undefined ? error.stack.replace(/^Error: /, '') : String(error))
    : `the database was made by a newer Switchboard (schema ${newer[1]}; this build reads up to ${newer[2]}). Install the newest build: run npm run install-local in the newest checkout. Keep switchboard.db: it holds every work item.`;
}

// node:sqlite prints an ExperimentalWarning when the store opens (mechanics M1); it is expected, so keep it out of the log.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  if (String(warning).includes('SQLite is an experimental feature')) {
    return;
  }

  (emitWarning as (...args: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

process.on('uncaughtException', (error) => {
  writeError(logLine(new Date(), 'error', `server: unexpected error: ${error instanceof Error && error.stack !== undefined ? error.stack.replace(/^Error: /, '') : String(error)}`));
  process.exit(1);
});

process.on('unhandledRejection', (error) => {
  writeError(logLine(new Date(), 'error', `server: unexpected error in a promise nothing awaited: ${error instanceof Error && error.stack !== undefined ? error.stack.replace(/^Error: /, '') : String(error)}`));
});

// Every server.js command, the supervisor and `start` included, so nothing it starts inherits them (mechanics M149).
dropColourOverrides(process.env);

// The link kinds, in the order a URL is tried, for the server and its snapshot worker.
const LINK_KINDS = linkKindRegistry(githubLinkKinds);
// The work item actions, in menu order, for the server and its snapshot worker.
const WORK_ACTIONS = workActionRegistry(BUILT_IN_ACTIONS);

// The server runs its own bundle again as its snapshot worker (architecture.md § Server lifecycle).
if (isSnapshotWorker()) {
  runSnapshotWorker(BUILT_IN_PROVIDERS, LINK_KINDS, WORK_ACTIONS);
} else {
  void main(process.argv.slice(2))
    .then((code) => {
      if (code >= 0) {
        process.exit(code);
      }
    })
    .catch((error: unknown) => {
      writeError(logLine(new Date(), 'error', `server: did not start: ${failedStart(error)}`));
      process.exit(1);
    });
}
