// Moves settings.json's one background Dim and Blur, from before each colour scheme had its own, to the dark scheme's once.

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * settings.json's value with the one background's Dim and Blur from before each scheme had its own, `web.background.dim` and `.blur`, moved to
 * the dark scheme's, `web.background.dark`, where it does not set them already, with a line for each; null when it holds neither.
 */
export function moveBackgroundLook(file: unknown): { value: JsonObject; lines: string[] } | null {
  const background = isObject(file) && isObject(file['web']) ? file['web']['background'] : undefined;

  if (!isObject(background) || !['dim', 'blur'].some((key) => Object.hasOwn(background, key))) {
    return null;
  }

  const value = structuredClone(file) as JsonObject;
  const moving = (value['web'] as JsonObject)['background'] as JsonObject;
  const dark: JsonObject = isObject(moving['dark']) ? moving['dark'] : {};
  const lines: string[] = [];

  for (const key of ['dim', 'blur']) {
    if (!Object.hasOwn(moving, key)) {
      continue;
    }

    if (Object.hasOwn(dark, key)) {
      lines.push(`dropped web.background.${key}, since web.background.dark.${key} is set.`);
    } else {
      dark[key] = moving[key];
      lines.push(`moved web.background.${key} to web.background.dark.${key}.`);
    }

    delete moving[key];
  }

  // A dark scheme that is not an object is left for the parse to refuse.
  if (moving['dark'] === undefined) {
    moving['dark'] = dark;
  }

  return { value, lines };
}
