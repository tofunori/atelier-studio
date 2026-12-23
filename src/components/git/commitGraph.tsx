import type { GitCommitSummary } from "./types";

type GraphConnection = { from: number; to: number };

export type CommitGraphRow = {
  lane: number;
  laneCount: number;
  introduced: boolean;
  continuations: GraphConnection[];
  parents: GraphConnection[];
};

/** Builds stable graph lanes from Git's topological commit order. */
export function buildCommitGraph(commits: GitCommitSummary[]): CommitGraphRow[] {
  let active: string[] = [];
  return commits.map((commit) => {
    const top = [...active];
    let lane = top.indexOf(commit.sha);
    const introduced = lane < 0;
    const working = [...top];
    if (introduced) {
      lane = working.length;
      working.push(commit.sha);
    }

    const bottom = working.filter((_, index) => index !== lane);
    let insertion = Math.min(lane, bottom.length);
    for (const parent of commit.parents) {
      if (!bottom.includes(parent)) bottom.splice(insertion++, 0, parent);
    }

    const continuations = top.flatMap((sha, from) => {
      if (sha === commit.sha) return [];
      const to = bottom.indexOf(sha);
      return to < 0 ? [] : [{ from, to }];
    });
    const parents = commit.parents.flatMap((sha) => {
      const to = bottom.indexOf(sha);
      return to < 0 ? [] : [{ from: lane, to }];
    });
    const laneCount = Math.max(1, top.length, bottom.length, lane + 1);
    active = bottom;
    return { lane, laneCount, introduced, continuations, parents };
  });
}

/* La voie principale reste neutre : la couleur ne sert qu'à suivre une branche
   à côté d'elle. */
const GRAPH_COLORS = [
  "var(--text-muted)",
  "var(--info)",
  "var(--status-success)",
  "var(--status-warning)",
];

/** Hauteur d'une rangée de commit : les traits s'y raccordent bout à bout. */
export const GRAPH_ROW = 44;
const MIDDLE = GRAPH_ROW / 2;

function x(lane: number) { return 6 + lane * 12; }
function color(lane: number) { return GRAPH_COLORS[lane % GRAPH_COLORS.length]; }
function curve(from: number, to: number, start: number, end: number) {
  const middle = (start + end) / 2;
  return `M ${x(from)} ${start} C ${x(from)} ${middle}, ${x(to)} ${middle}, ${x(to)} ${end}`;
}

/** Voies réservées à gauche de TOUTES les rangées : les titres gardent le même
 * bord d'une rangée à l'autre. Au-delà de six, seules les rangées larges débordent. */
export function graphLanes(rows: CommitGraphRow[]) {
  return Math.min(6, rows.reduce((most, row) => Math.max(most, row.laneCount), 1));
}

export function CommitGraph({ row, merge, lanes = 1 }: { row: CommitGraphRow; merge: boolean; lanes?: number }) {
  const width = x(Math.max(lanes, row.laneCount) - 1) + 6;
  return (
    <svg
      className="git-commit-graph"
      width={width}
      height={GRAPH_ROW}
      viewBox={`0 0 ${width} ${GRAPH_ROW}`}
      aria-hidden="true"
      data-lane={row.lane}
      data-lanes={row.laneCount}
      data-merge={merge || undefined}
    >
      {row.continuations.map((connection, index) => (
        <path key={`c-${index}`} d={curve(connection.from, connection.to, 0, GRAPH_ROW)} stroke={color(connection.from)} />
      ))}
      {!row.introduced && <path d={`M ${x(row.lane)} 0 L ${x(row.lane)} ${MIDDLE}`} stroke={color(row.lane)} />}
      {row.parents.map((connection, index) => (
        <path key={`p-${index}`} d={curve(connection.from, connection.to, MIDDLE, GRAPH_ROW)} stroke={color(index ? connection.to : connection.from)} />
      ))}
      {/* Une fusion se lit à son cercle vide, un commit à son point plein. */}
      <circle cx={x(row.lane)} cy={MIDDLE} r={merge ? 3.5 : 3} stroke={color(row.lane)} fill={merge ? undefined : color(row.lane)} />
    </svg>
  );
}
