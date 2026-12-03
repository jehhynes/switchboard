import { startBackground } from '../../chrome/src/background.js';
import { githubHandlers } from '../../chrome/src/github/background.js';

startBackground(githubHandlers);
