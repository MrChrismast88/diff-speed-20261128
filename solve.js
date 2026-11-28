// A faster drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// This module is an independent implementation of the rule makefun-diff
// states: a text is cut into lines after every "\n" (a "\r" is part of its
// line, a last line with no "\n" is a line too, the empty text has none);
// two lines are equal only as the same code units, newline or its absence
// included. The edit script keeps the common prefix of lines, then the
// common suffix of the lines left, and between them runs Myers's greedy
// search from the first lines: for d = 0, 1, 2, ... edits and each diagonal
// k = x - y from -d to d in steps of 2, the furthest point a path of d
// edits reaches on k is one old line past the furthest (d-1)-point on
// diagonal k - 1 (a deletion) or one new line past the furthest (d-1)-point
// on diagonal k + 1 (an insertion), whichever lies further into the old
// text, and the deletion when both reach the same point; a move past the
// end of either text is no candidate, no edge diagonal is pruned, and from
// that point the path follows every run of lines equal in both as far as it
// goes; the first path to reach both ends is the script. The patch is a
// line "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then each
// hunk's line "@ os ol ns nl" and one line per line it covers ("=" kept,
// "-" deleted, "+" inserted); each run of changes lists its deletions
// before its insertions and shows up to 3 kept lines before and after it,
// and two runs at most 6 kept lines apart share a hunk. A line that ends
// its text with no newline is written with one and followed by a line "%".
// Identical texts are the first line alone.
//
// How this implementation is faster than the reference's jsdiff-style
// search, while returning the same script on every input:
//
//   - The search keeps its furthest-reached point per (d, k) in typed
//     arrays (one small Int32/Uint16 array per d, holding x + 1 so that 0
//     means "no path", which a fresh typed array already holds), instead
//     of allocating a linked path object per diagonal per d. The forward
//     pass is a tight loop of integer reads and one snake walk per (d, k).
//   - The script is recovered by backtracking through those stored arrays
//     from the end, re-applying the same choice rule (deletion wins a
//     tie) at each (d, k), so the recovered script is the one the forward
//     search built. Backtracking is O(D + the kept lines), not O(D^2).
//   - Lines are interned once per case to small integer ids, so the snake
//     walks and the prefix/suffix trims compare integers, not strings.
//   - One-sided middles (one text's lines exhausted by the trims) are
//     answered directly as a single run, which also keeps the search's
//     storage bounded on degenerate inputs.
//
// Nothing is cached from one case to the next: every run() call interns
// its own lines and builds its own search arrays. Dependency-free.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The op codes of a kept, a deleted and an inserted line, in run order. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The op character the patch writes for each op code. */
const OP_CHAR = ['=', '-', '+'];

/** The line count of a text: its newlines, plus one when it ends bare. */
function countLines(text) {
  if (text === '') return 0;
  let n = 0;
  let at = -1;
  for (;;) {
    at = text.indexOf('\n', at + 1);
    if (at === -1) break;
    n++;
  }
  if (text.charCodeAt(text.length - 1) !== 10) n++;
  return n;
}

/**
 * A text's lines and their interned ids. Lines keep their "\n" (the last
 * one without, when the text does not end in one); the empty text has no
 * lines. `map` is shared by both texts of one case so equal lines share
 * an id, and `nextId` is the first id not yet used.
 */
function tokenize(text, map, nextId) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(parts.length);
  const ids = new Int32Array(parts.length);
  let c = 0;
  for (let i = 0; i < last; i++) {
    const line = parts[i] + '\n';
    lines[c] = line;
    let id = map.get(line);
    if (id === undefined) {
      id = nextId++;
      map.set(line, id);
    }
    ids[c++] = id;
  }
  if (parts[last] !== '') {
    const line = parts[last];
    lines[c] = line;
    let id = map.get(line);
    if (id === undefined) {
      id = nextId++;
      map.set(line, id);
    }
    ids[c++] = id;
  }
  lines.length = c;
  return { lines, ids: ids.subarray(0, c), nextId };
}

/**
 * The runs of the edit script of the middle (the lines between the common
 * prefix and suffix): [{ kind, count }], in order, same-kind runs merged.
 * `a` and `b` are the middle's interned line ids, `N` and `M` their
 * lengths. Both are non-empty here; the one-sided middles are answered
 * by the caller without a search.
 */
function myersRuns(a, b, N, M) {
  // One typed array per d, holding x + 1 (0 = no path on that diagonal).
  // Uint16 when every x + 1 fits in it, Int32 otherwise.
  const VType = Math.max(N, M) < 65535 ? Uint16Array : Int32Array;
  const Vs = [];
  let D = -1;
  let endK = 0;
  const maxD = N + M;
  for (let d = 0; d <= maxD; d++) {
    const V = new VType(2 * d + 1);
    const Vp = d > 0 ? Vs[d - 1] : null;
    if (d === 0) {
      let x = 0;
      let y = 0;
      // Both bounds are stated so the engine can drop the typed arrays'
      // bounds checks inside the run.
      while (x < N && y < M && a[x] === b[y]) {
        x++;
        y++;
      }
      V[0] = x + 1;
      if (x === N && y === M) {
        D = 0;
        endK = 0;
      }
    } else {
      // The edge diagonals take one candidate each, so they are handled
      // apart: k = -d an insertion only, k = d a deletion only. The
      // interior diagonals take both, and their Vp reads are in range
      // by construction, which lets the engine drop the bounds checks.
      // The deletion's point is one old line past Vp on k - 1, the
      // insertion's is Vp on k + 1 with old lines unchanged; the deletion
      // wins when both reach the same point, so it is taken first and the
      // insertion only replaces it when strictly further.
      {
        const k = -d;
        const xq1 = Vp[0];
        if (xq1 !== 0 && xq1 + d - 2 < M) {
          let x = xq1 - 1;
          let y = x - k;
          while (x < N && y < M && a[x] === b[y]) {
            x++;
            y++;
          }
          V[0] = x + 1;
          if (x === N && y === M) {
            D = d;
            endK = k;
          }
        }
      }
      if (D < 0) {
        for (let k = -d + 2, idx = 2; k <= d - 2; k += 2, idx += 2) {
          let best = -1;
          const xp1 = Vp[idx - 2];
          if (xp1 !== 0 && xp1 - 1 < N) best = xp1;
          const xq1 = Vp[idx];
          if (xq1 !== 0 && xq1 - k - 2 < M) {
            const cand = xq1 - 1;
            if (cand > best) best = cand;
          }
          if (best < 0) continue; // no candidate reaches this diagonal
          let x = best;
          let y = x - k;
          while (x < N && y < M && a[x] === b[y]) {
            x++;
            y++;
          }
          V[idx] = x + 1;
          if (x === N && y === M) {
            D = d;
            endK = k;
            break;
          }
        }
      }
      if (D < 0) {
        const k = d;
        const xp1 = Vp[2 * d - 2];
        if (xp1 !== 0 && xp1 - 1 < N) {
          let x = xp1;
          let y = x - k;
          while (x < N && y < M && a[x] === b[y]) {
            x++;
            y++;
          }
          V[2 * d] = x + 1;
          if (x === N && y === M) {
            D = d;
            endK = k;
          }
        }
      }
    }
    Vs.push(V);
    if (D >= 0) break;
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack from (N, M) at d = D: at each step the move is re-decided
  // from V_{d-1} by the same rule, the snake is what is left between the
  // move's point and the endpoint, and the step back undoes the move.
  // The segments are collected from the end, then reversed and merged.
  const rev = [];
  let x = N;
  let y = M;
  let k = endK;
  for (let d = D; d >= 1; d--) {
    const Vp = Vs[d - 1];
    const idx = k + d;
    const lastIdx = 2 * d - 2;
    let best = -1;
    let isDel = false;
    if (idx >= 2) {
      const xp1 = Vp[idx - 2];
      if (xp1 !== 0 && xp1 - 1 < N) {
        best = xp1;
        isDel = true;
      }
    }
    if (idx <= lastIdx) {
      const xq1 = Vp[idx];
      if (xq1 !== 0 && xq1 - k - 2 < M) {
        const cand = xq1 - 1;
        if (cand > best) {
          best = cand;
          isDel = false;
        }
      }
    }
    if (best < 0) throw new Error('makefun-diff: backtrack failed');
    const x0 = best;
    const y0 = x0 - k;
    const snake = x - x0;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: isDel ? DELETE : INSERT, count: 1 });
    if (isDel) {
      x = x0 - 1;
      y = y0;
      k -= 1;
    } else {
      x = x0;
      y = y0 - 1;
      k += 1;
    }
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const s = rev[i];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === s.kind) last.count += s.count;
    else runs.push({ kind: s.kind, count: s.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.charCodeAt(line.length - 1) === 10 ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new, as one JSON string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;
  if (oldText === newText) {
    const n = countLines(oldText);
    return `${FORMAT} old=${n} new=${n} hunks=0 deleted=0 inserted=0\n`;
  }
  const map = new Map();
  const ta = tokenize(oldText, map, 0);
  const tb = tokenize(newText, map, ta.nextId);
  const a = ta.lines;
  const b = tb.lines;
  const aIds = ta.ids;
  const bIds = tb.ids;
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  let midRuns;
  if (N === 0 && M === 0) midRuns = [];
  else if (N === 0) midRuns = [{ kind: INSERT, count: M }];
  else if (M === 0) midRuns = [{ kind: DELETE, count: N }];
  else midRuns = myersRuns(aIds.subarray(prefix, n - suffix), bIds.subarray(prefix, m - suffix), N, M);

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of midRuns) {
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  if (suffix > 0) {
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === KEEP) last.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }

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
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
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
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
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
      for (; at < c.o; at++) out.push(written(OP_CHAR[KEEP], a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(OP_CHAR[DELETE], a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(OP_CHAR[INSERT], b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(OP_CHAR[KEEP], a[at]));
  }
  return out.join('');
}
