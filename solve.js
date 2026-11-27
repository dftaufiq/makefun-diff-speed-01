// Fast exact drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// Same answer as makefun-diff 1.0.0 for every input, computed faster:
// lines are interned to integer ids once, then Myers's greedy search runs
// on typed arrays (no per-step object allocation, no linked-list history),
// with the V-array of every depth kept so the script is recovered by
// backtracking. Every rule of the house reference is replicated exactly:
// common prefix, then common suffix, then the greedy search from the first
// lines, keeping on each diagonal the path furthest into the old text, and
// when a deletion and an insertion reach the same point the deletion's;
// no move past either text's end, no pruning of edge diagonals, and every
// run of equal lines followed as far as it goes. The patch is built with
// the reference's own layout (header, hunks, 3 lines of context, `%` for
// a line with no newline).

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text, map, table) {
  const lines = [];
  const ids = [];
  let start = 0;
  let n = 0;
  for (;;) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) break;
    const line = text.slice(start, idx + 1);
    lines[n] = line;
    let id = map.get(line);
    if (id === undefined) {
      id = table.length;
      map.set(line, id);
      table.push(line);
    }
    ids[n++] = id;
    start = idx + 1;
  }
  if (start < text.length) {
    const line = text.slice(start);
    lines[n] = line;
    let id = map.get(line);
    if (id === undefined) {
      id = table.length;
      map.set(line, id);
      table.push(line);
    }
    ids[n++] = id;
  }
  return { lines, ids: Int32Array.from(ids) };
}

/**
 * The runs of the edit script of a into b: [{ kind, count }], in order.
 * a and b hold interned line ids. Replicates the house reference's search:
 * V[d][k] is the old-lines-consumed count x of the furthest path of d
 * edits on diagonal k (x - y = k), after its snake; -1 where no path of
 * d edits reaches k. The first (d, k) in k order to reach both ends wins.
 */
function editRuns(a, b) {
  const N = a.length;
  const M = b.length;
  // rows[d] is V_d as an Int32Array indexed by j = (k + d) / 2, value x or -1.
  const rows = [];
  let cur = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < N && y < M && a[x] === b[y]) {
    x++;
    y++;
  }
  cur[0] = x;
  rows.push(cur);
  if (x === N && y === M) return x > 0 ? [{ kind: KEEP, count: x }] : [];
  let D = -1;
  let kEnd = 0;
  outer: for (let d = 1; d <= N + M; d++) {
    const prev = rows[d - 1];
    cur = new Int32Array(d + 1);
    cur.fill(-1);
    // j = 0 (k = -d): insertion only; the deletion's diagonal is out of range.
    {
      const k = -d;
      const xIns = prev[0];
      const yIns = xIns - (k + 1);
      if (xIns >= 0 && yIns < M) {
        let xx = xIns;
        let yy = xIns - k;
        while (xx < N && yy < M && a[xx] === b[yy]) {
          xx++;
          yy++;
        }
        cur[0] = xx;
        if (xx === N && yy === M) {
          D = d;
          kEnd = k;
          rows.push(cur);
          break outer;
        }
      }
    }
    // Interior diagonals: both candidates exist; indices into prev are in range.
    for (let j = 1, k = 2 - d; j < d; j++, k += 2) {
      const xDel = prev[j - 1]; // V_{d-1}[k-1], old lines consumed
      const xIns = prev[j]; // V_{d-1}[k+1]
      const canRemove = xDel >= 0 && xDel < N;
      const yIns = xIns - (k + 1); // new lines consumed by the insertion's path
      const canAdd = xIns >= 0 && yIns < M;
      if (!canRemove && !canAdd) continue;
      // The candidate further into the old text; the deletion on a tie.
      // Deletion's x after the step is xDel + 1, insertion's is xIns.
      const xp = canRemove && (!canAdd || xDel >= xIns - 1) ? xDel + 1 : xIns;
      let xx = xp;
      let yy = xp - k;
      while (xx < N && yy < M && a[xx] === b[yy]) {
        xx++;
        yy++;
      }
      cur[j] = xx;
      if (xx === N && yy === M) {
        D = d;
        kEnd = k;
        rows.push(cur);
        break outer;
      }
    }
    // j = d (k = d): deletion only; the insertion's diagonal is out of range.
    {
      const k = d;
      const xDel = prev[d - 1];
      if (xDel >= 0 && xDel < N) {
        let xx = xDel + 1;
        let yy = xx - k;
        while (xx < N && yy < M && a[xx] === b[yy]) {
          xx++;
          yy++;
        }
        cur[d] = xx;
        if (xx === N && yy === M) {
          D = d;
          kEnd = k;
          rows.push(cur);
          break outer;
        }
      }
    }
    rows.push(cur);
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack from (N, M) through the stored V rows, re-deriving each
  // depth's chosen step from the same candidate rule as the forward pass.
  const rev = [];
  x = N;
  y = M;
  let k = kEnd;
  for (let d = D; d >= 1; d--) {
    const prev = rows[d - 1];
    const j = (k + d) >> 1;
    const xDel = j > 0 ? prev[j - 1] : -1;
    const xIns = j < d ? prev[j] : -1;
    const canRemove = xDel >= 0 && xDel < N;
    const yIns = xIns - (k + 1);
    const canAdd = xIns >= 0 && yIns < M;
    const del = canRemove && (!canAdd || xDel >= xIns - 1);
    let xPre;
    let xPrev;
    let yPrev;
    let kPrev;
    if (del) {
      xPre = xDel + 1;
      xPrev = xDel;
      yPrev = xDel - (k - 1);
      kPrev = k - 1;
    } else {
      xPre = xIns;
      xPrev = xIns;
      yPrev = xIns - (k + 1);
      kPrev = k + 1;
    }
    const snake = x - xPre;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: del ? DELETE : INSERT, count: 1 });
    x = xPrev;
    y = yPrev;
    k = kPrev;
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new (the header). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const table = [];
  const a = tokenize(input.old, map, table);
  const b = tokenize(input.new, map, table);
  const aLines = a.lines;
  const bLines = b.lines;
  const aIds = a.ids;
  const bIds = b.ids;
  const n = aIds.length;
  const m = bIds.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(aIds.subarray(prefix, n - suffix), bIds.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines[at]));
  }
  return out.join('');
}
