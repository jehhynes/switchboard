export interface Run {
  name: string;
  script: string;
  args: string[];
}
export const RUNS: Run[];
export function runsFor(files: string[]): { runs: string[]; files: { file: string; runs: string[] }[] };
