import { githubCodeHost, githubPlugin } from '@volant/github';
import type { CodeHost } from '@volant/domain/contract/codeHost';
import type { SourceSettings } from '@volant/domain/settings/settings';
import { zohoPlugin } from '@volant/zoho';
import { pluginSet } from '../sources/plugins.js';
import { keyLabelsOf } from '../read-model/rows.js';

export const BUILT_IN_PLUGINS = [githubPlugin, zohoPlugin];
export const TEST_PLUGINS = pluginSet([], BUILT_IN_PLUGINS);
export const BUILT_IN_CODE_HOSTS = (sources: () => Record<string, SourceSettings>): readonly CodeHost[] => [githubCodeHost(sources)];
/** The built-in kinds' key labels, as the composition root gives them. */
export const BUILT_IN_KEY_LABELS = keyLabelsOf(BUILT_IN_PLUGINS);
