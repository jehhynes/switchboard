import { linkKindRegistry } from '@volant/domain/links/linkKinds';
import { githubLinkKinds } from '@volant/github/links';
import { loadConsole } from './console/consoleFeature.js';
import { loadDiff, loadMermaid, startPage } from './main.js';

// The page started: the boot screen in index.html (src/pwa/boot.js) gives way to the page's own.
(window as unknown as { volantStarted: boolean }).volantStarted = true;
document.getElementById('boot')?.remove();

startPage(document.getElementById('root')!, {
  fetch: (...args) => fetch(...args),
  // The link kinds link tabs name links by, in the order a URL is tried.
  linkKinds: linkKindRegistry(githubLinkKinds),
  EventSource,
  now: Date.now,
  loadMermaid,
  loadConsole,
  loadDiff,
  build: document.querySelector<HTMLMetaElement>('meta[name="volant-build"]')?.content || null,
  reload: () => location.reload(),
});

// The installed page's shell (architecture.md § Web page, App shell); a browser without service workers, or a refused one, loads the page from the server each time.
void navigator.serviceWorker?.register('/page/sw.js', { scope: '/page/' }).catch(() => {});
