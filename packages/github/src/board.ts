export interface ProjectRef {
  number: number;
  owner: { login: string };
}

export interface ProjectItem {
  /** Null for a project the token cannot see. */
  project: ProjectRef | null;
  fieldValueByName: { name: string; updatedAt?: string } | null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A project item's project: null for a project the token cannot see, else its number and owner's login. */
export function isProject(project: unknown): project is ProjectRef | null {
  return project === null || (isRecord(project) && typeof project.number === 'number' && isRecord(project.owner) && typeof project.owner.login === 'string');
}

/**
 * The issue's item on the board `onBoard` matches, or undefined when the issue is not on it. Throws when an item lacks its project's number or owner, or the
 * board's item lacks its status, which decide scope (PRD R88). Another project's status is not checked: where its field is not single-select,
 * GitHub answers an empty object.
 */
export function boardItem(projectItems: unknown, onBoard: (project: ProjectRef | null) => boolean): ProjectItem | undefined {
  const nodes = isRecord(projectItems) ? projectItems.nodes : undefined;

  if (!Array.isArray(nodes)) {
    throw new Error('GitHub returned project items without their list.');
  }

  for (const item of nodes) {
    if (!isRecord(item) || !isProject(item.project)) {
      throw new Error('GitHub returned a project item without its project.');
    }
  }

  const item = (nodes as ProjectItem[]).find((entry) => onBoard(entry.project));
  const status: unknown = item?.fieldValueByName;

  if (item !== undefined && !(status === null || (isRecord(status) && typeof status.name === 'string'))) {
    throw new Error('GitHub returned the board item without its status.');
  }

  return item;
}
