import { linkKindRegistry } from '@switchboard/domain/links/linkKinds';
import { githubLinkKinds } from '@switchboard/github/links';
import { startBackground } from './background.js';
import { githubHandlers } from './github/background.js';
import { startExternal } from './external.js';

// The link kinds the tab group tells pages apart by, in the order a URL is tried.
startExternal(startBackground(githubHandlers), linkKindRegistry(githubLinkKinds));
