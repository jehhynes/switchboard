import { githubCodeHost, githubPlugin } from '@switchboard/github';
import type { CodeHost, SourceSettings } from '@switchboard/core';
import { zohoPlugin } from '@switchboard/zoho';
import { pluginSet } from '../sources/plugins.js';

export const BUILT_IN_PLUGINS = [githubPlugin, zohoPlugin];
export const TEST_PLUGINS = pluginSet([], BUILT_IN_PLUGINS);
export const BUILT_IN_CODE_HOSTS = (sources: () => Record<string, SourceSettings>): readonly CodeHost[] => [githubCodeHost(sources)];
