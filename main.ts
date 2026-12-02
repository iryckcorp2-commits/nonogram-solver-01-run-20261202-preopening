// Nonogram solver: exact line propagation (forward/backward DP per line),
// single-cell probing at every search node, and deterministic depth-first
// search branching on whole-line placements when a line has few of them,
// else on one cell of the most constrained line.
// Written from scratch for this bounty. Node stdlib only, no clock reads,
// no randomness: every choice is a deterministic function of the puzzle.
// Work is budgeted by counting search nodes and line solves, never by time,
// so two runs on the same input write identical bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNK = 0;
const FIL = 1;
const EMP = 2;

// ---- global deterministic work budget (shared across all 10 instances) ----
let nodesUsed = 0;
const NODE_BUDGET = 30000; // DFS nodes across the whole run
let solvesUsed = 0;
const SOLVE_BUDGET = 1000000; // single-line DP solves across the whole run
let budgetOut = false;
// per-puzzle caps, so one hard puzzle cannot eat the whole run's budget
let pzNodes0 = 0;
let pzSolves0 = 0;
let pzSolveCap = 100000;
let stopPuzzle = false;
const PZ_NODE_CAP = 3000;
// Big puzzles (60-70 a side) resist this search: probing finds almost
// nothing at the root and each trial is dear. Give them a much smaller
// share so the run stays well inside the wall budget; small and medium
// puzzles, which this search does solve, get the full share.
const PZ_SOLVE_CAP_SMALL = 100000;
const PZ_SOLVE_CAP_BIG = 40000;

// ---- puzzle parsing ----
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const parts = lines[0].trim().split(/\s+/);
  const width = Number(parts[0]);
  const height = Number(parts[1]);
  const clue = (s) => {
    const t = s.trim();
    if (t === '0' || t === '') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y] ?? '0'));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x] ?? '0'));
  return { width, height, rows, cols };
}

// ---- scratch buffers reused by the DP routines (single-threaded, no reentry) ----
let scrCap = 0;
let scrFwd, scrBwd, scrPreE, scrPreF, scrCanEmp, scrFill, scrWays, scrOut, scrRowBuf, scrColBuf;
function ensureScratch(L, k) {
  const need = (k + 1) * (L + 1);
  if (need > scrCap) {
    scrCap = need;
    scrFwd = new Uint8Array(scrCap);
    scrBwd = new Uint8Array(scrCap);
    scrWays = new Int32Array(scrCap);
  }
  if (L + 1 > (scrPreE?.length ?? 0)) {
    scrPreE = new Int32Array(L + 1);
    scrPreF = new Int32Array(L + 1);
    scrCanEmp = new Uint8Array(L + 1);
    scrFill = new Int32Array(L + 2);
    scrOut = new Int8Array(L + 1);
    scrRowBuf = new Int8Array(L + 1);
    scrColBuf = new Int8Array(L + 1);
  }
}

// ---- exact line solver by forward/backward DP ----
// line: array of UNK/FIL/EMP, clue: block lengths.
// Returns null on contradiction, else an array where each cell is UNK (both
// values possible), FIL (filled in every placement) or EMP (empty in every).
function solveLine(line, clue) {
  const L = line.length;
  const k = clue.length;
  if (solvesUsed >= SOLVE_BUDGET) { budgetOut = true; return null; }
  solvesUsed++;
  ensureScratch(L, k);
  const preE = scrPreE, preF = scrPreF;
  preE[0] = 0; preF[0] = 0;
  for (let i = 0; i < L; i++) {
    preE[i + 1] = preE[i] + (line[i] === EMP ? 1 : 0);
    preF[i + 1] = preF[i] + (line[i] === FIL ? 1 : 0);
  }
  const W = L + 1;
  const fwd = scrFwd;
  const bwd = scrBwd;
  // boundary cells the DP never writes but reads: zero them every call,
  // since the scratch buffers are reused across calls.
  for (let j = 0; j <= k; j++) { fwd[j * W] = 0; bwd[j * W + L] = 0; }
  // fwd[j][i]: first j blocks can be placed inside cells [0, i)
  for (let i = 0; i <= L; i++) fwd[i] = preF[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (fwd[base + i - 1] && line[i - 1] !== FIL) ok = 1;
      const s = i - len;
      if (!ok && s >= 0 && preE[i] - preE[s] === 0) {
        if (j === 1) ok = fwd[s] ? 1 : 0;
        else if (s >= 1 && line[s - 1] !== FIL && fwd[prev + s - 1]) ok = 1;
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * W + L]) return null;
  // bwd[j][i]: blocks j..k-1 can be placed inside cells [i, L)
  for (let i = 0; i <= L; i++) bwd[k * W + i] = preF[L] - preF[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W;
    const next = (j + 1) * W;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FIL && bwd[base + i + 1]) ok = 1;
      const e = i + len;
      if (!ok && e <= L && preE[e] - preE[i] === 0) {
        if (j === k - 1) ok = bwd[k * W + e] ? 1 : 0;
        else if (e < L && line[e] !== FIL && bwd[next + e + 1]) ok = 1;
      }
      bwd[base + i] = ok;
    }
  }
  const out = scrOut;
  // A cell can be empty iff some split j has fwd[j][c] and bwd[j][c+1].
  // A known filled cell can never be empty.
  const canEmp = scrCanEmp;
  for (let c = 0; c < L; c++) {
    canEmp[c] = 0;
    if (line[c] === FIL) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W + c] && bwd[j * W + c + 1]) { canEmp[c] = 1; break; }
    }
  }
  // A cell can be filled iff it lies inside some feasible block placement.
  const fillCnt = scrFill;
  for (let c = 0; c <= L; c++) fillCnt[c] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (preE[s + len] - preE[s] !== 0) continue;
      let left;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FIL && fwd[j * W + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right;
      if (j === k - 1) right = bwd[k * W + e] === 1;
      else right = e < L && line[e] !== FIL && bwd[(j + 1) * W + e + 1] === 1;
      if (!right) continue;
      fillCnt[s]++;
      fillCnt[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillCnt[c];
    const canFil = run > 0;
    const canE = canEmp[c] === 1;
    if (!canFil && !canE) return null;
    out[c] = canFil && canE ? UNK : canFil ? FIL : EMP;
  }
  return scrOut.subarray(0, L);
}

// Count placements of a line consistent with known cells, capped at cap+1.
function countPlacements(line, clue, cap) {
  const L = line.length;
  const k = clue.length;
  const W = L + 1;
  ensureScratch(L, k);
  const ways = scrWays;
  const preE = scrPreE, preF = scrPreF;
  preE[0] = 0; preF[0] = 0;
  for (let i = 0; i < L; i++) {
    preE[i + 1] = preE[i] + (line[i] === EMP ? 1 : 0);
    preF[i + 1] = preF[i] + (line[i] === FIL ? 1 : 0);
  }
  for (let j = 0; j <= k; j++) ways[j * W] = 0; // boundary cells never written below
  const capped = (a, b) => {
    const s = a + b;
    return s > cap ? cap + 1 : s;
  };
  // ways[0][i]: 1 iff no filled cell in [0, i)
  for (let i = 0; i <= L; i++) ways[i] = preF[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    for (let i = 1; i <= L; i++) {
      let v = 0;
      if (line[i - 1] !== FIL) v = capped(v, ways[j * W + i - 1]);
      const s = i - len;
      if (s >= 0 && preE[i] - preE[s] === 0) {
        if (j === 1) v = capped(v, ways[s]);
        else if (s >= 1 && line[s - 1] !== FIL) v = capped(v, ways[(j - 1) * W + s - 1]);
      }
      ways[j * W + i] = v;
    }
  }
  return ways[k * W + L];
}

// Enumerate every placement of a line consistent with known cells.
// Each placement is an Int8Array of FIL/EMP of length L.
function enumPlacements(line, clue, out) {
  const L = line.length;
  const k = clue.length;
  const cur = new Int8Array(L).fill(EMP);
  const rec = (j, pos) => {
    if (out.length > 64) return; // safety cap; caller only branches on small counts
    if (j === k) {
      for (let t = pos; t < L; t++) if (line[t] === FIL) return;
      out.push(cur.slice());
      return;
    }
    const len = clue[j];
    let rest = 0;
    for (let q = j + 1; q < k; q++) rest += clue[q] + 1;
    for (let s = pos; s + len + rest <= L; s++) {
      if (s > pos && line[s - 1] === FIL) break; // separator cell cannot be filled
      let ok = true;
      for (let t = s; t < s + len; t++) if (line[t] === EMP) { ok = false; break; }
      if (!ok) {
        if (line[s] === FIL) break; // a filled cell must be covered by this block
        continue;
      }
      let pre = true;
      for (let t = pos; t < s; t++) if (line[t] === FIL) { pre = false; break; }
      if (!pre) break;
      for (let t = s; t < s + len; t++) cur[t] = FIL;
      rec(j + 1, s + len + 1);
      for (let t = s; t < s + len; t++) cur[t] = EMP;
      if (line[s] === FIL) break; // this filled cell is covered only by a block starting here
    }
  };
  rec(0, 0);
  return out;
}

// ---- propagation to a fixed point (dirty-line worklist) ----
// grid is Int8Array W*H. rowDirty/colDirty are Uint8Arrays (null = all dirty).
// Returns 'solved' | 'stuck' | 'contradiction'. Mutates grid in place.
// A fully filled grid is verified directly against every clue.
function verifyGrid(pz, grid) {
  const { width: W, height: H, rows, cols } = pz;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    const blocks = [];
    let run = 0;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === FIL) run++;
      else if (run > 0) { blocks.push(run); run = 0; }
    }
    if (run > 0) blocks.push(run);
    if (!same(blocks, rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const blocks = [];
    let run = 0;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === FIL) run++;
      else if (run > 0) { blocks.push(run); run = 0; }
    }
    if (run > 0) blocks.push(run);
    if (!same(blocks, cols[x])) return false;
  }
  return true;
}

function propagate(pz, grid, rowDirty, colDirty) {
  const { width: W, height: H, rows, cols } = pz;
  ensureScratch(Math.max(W, H), 0); // size the shared row/col buffers first
  const rd = rowDirty ?? new Uint8Array(H).fill(1);
  const cd = colDirty ?? new Uint8Array(W).fill(1);
  // NOTE: subarray views, so solveLine sees line.length === W (resp. H).
  // The raw scratch arrays are max(W,H)+1 long; passing them whole would
  // make solveLine solve a line one cell too long.
  const rowBuf = scrRowBuf.subarray(0, W);
  const colBuf = scrColBuf.subarray(0, H);
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 0; y < H; y++) {
      if (!rd[y]) continue;
      rd[y] = 0;
      let unk = 0;
      for (let x = 0; x < W; x++) { rowBuf[x] = grid[y * W + x]; if (rowBuf[x] === UNK) unk++; }
      if (unk === 0) continue;
      const r = solveLine(rowBuf, rows[y]);
      if (r === null) return 'contradiction';
      if (budgetOut) return 'stuck';
      for (let x = 0; x < W; x++) {
        if (r[x] !== rowBuf[x] && r[x] !== UNK) {
          grid[y * W + x] = r[x];
          cd[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!cd[x]) continue;
      cd[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) { colBuf[y] = grid[y * W + x]; if (colBuf[y] === UNK) unk++; }
      if (unk === 0) continue;
      const r = solveLine(colBuf, cols[x]);
      if (r === null) return 'contradiction';
      if (budgetOut) return 'stuck';
      for (let y = 0; y < H; y++) {
        if (r[y] !== colBuf[y] && r[y] !== UNK) {
          grid[y * W + x] = r[y];
          rd[y] = 1;
          changed = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNK) return 'stuck';
  return verifyGrid(pz, grid) ? 'solved' : 'contradiction';
}

// One trial: copy the grid, set one cell, propagate from that row+column only.
function trial(pz, grid, cell, value) {
  const { width: W, height: H } = pz;
  const g = grid.slice();
  g[cell] = value;
  const rd = new Uint8Array(H);
  const cd = new Uint8Array(W);
  rd[(cell / W) | 0] = 1;
  cd[cell % W] = 1;
  const status = propagate(pz, g, rd, cd);
  return { grid: g, status };
}

// Probing: try every unknown cell both ways. A value that contradicts is
// ruled out (the other value, with its propagations, is kept); cells both
// trials agree on are set. Repeats until a full pass moves nothing.
// Returns 'solved' | 'stuck' | 'contradiction'. Mutates grid in place.
function probe(pz, grid) {
  const { width: W, height: H } = pz;
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNK) continue;
      if (budgetOut || stopPuzzle) return 'stuck';
      const a = trial(pz, grid, cell, FIL);
      if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
      const b = trial(pz, grid, cell, EMP);
      if (b.status === 'solved') { grid.set(b.grid); return 'solved'; }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        moved = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        moved = true;
      } else {
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNK && a.grid[i] !== UNK && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          const st = propagate(pz, grid, null, null);
          if (st !== 'stuck') return st;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  return 'stuck';
}

// Pick the branching line: among the lines with the fewest unknown cells,
// the one with the fewest consistent placements (>1). Only a handful of
// candidate lines get their placements counted, so this stays cheap.
function pickBranch(pz, grid) {
  const { width: W, height: H, rows, cols } = pz;
  const cand = []; // {isRow, idx, unk}
  const rb = new Int8Array(W);
  for (let y = 0; y < H; y++) {
    let unk = 0;
    for (let x = 0; x < W; x++) { rb[x] = grid[y * W + x]; if (rb[x] === UNK) unk++; }
    if (unk > 0) cand.push({ isRow: true, idx: y, unk });
  }
  const cb = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    let unk = 0;
    for (let y = 0; y < H; y++) { cb[y] = grid[y * W + x]; if (cb[y] === UNK) unk++; }
    if (unk > 0) cand.push({ isRow: false, idx: x, unk });
  }
  if (cand.length === 0) return null;
  cand.sort((a, b) => a.unk - b.unk || (a.isRow === b.isRow ? a.idx - b.idx : a.isRow ? -1 : 1));
  let best = null;
  const tried = Math.min(cand.length, 6);
  for (let t = 0; t < tried; t++) {
    const c = cand[t];
    const line = c.isRow
      ? grid.slice(c.idx * W, (c.idx + 1) * W)
      : Int8Array.from({ length: H }, (_, y) => grid[y * W + c.idx]);
    const clue = c.isRow ? rows[c.idx] : cols[c.idx];
    const n = countPlacements(line, clue, 8);
    if (n > 1 && (best === null || n < best.count)) {
      best = { isRow: c.isRow, idx: c.idx, count: n, unk: c.unk };
      if (n === 2) break; // cannot do better than a binary split
    }
  }
  if (best !== null) return best;
  // no small-placement line among the candidates: branch on a single cell
  // of the most constrained line
  const c = cand[0];
  return { isRow: c.isRow, idx: c.idx, count: 99, unk: c.unk };
}

// Depth-first search. dr/dc are the dirty lines to start propagation from.
// Returns a solved grid, or null. `best` tracks the deepest propagated
// grid seen, for best-effort output on budget exhaustion.
function dfs(pz, grid, dr, dc, best) {
  if (budgetOut || stopPuzzle) return null;
  nodesUsed++;
  if (nodesUsed > NODE_BUDGET || nodesUsed - pzNodes0 > PZ_NODE_CAP ||
      solvesUsed - pzSolves0 > pzSolveCap) { stopPuzzle = true; return null; }
  let status = propagate(pz, grid, dr, dc);
  if (status === 'solved') return grid;
  if (status === 'contradiction' || budgetOut || stopPuzzle) return null;
  status = probe(pz, grid);
  if (status === 'solved') return grid;
  if (status === 'contradiction' || budgetOut || stopPuzzle) return null;
  let unk = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNK) unk++;
  if (unk < best.unk) { best.unk = unk; best.grid = grid.slice(); }
  if (unk === 0) return null; // full but unverified (should not happen)
  const branch = pickBranch(pz, grid);
  if (branch === null) return null;
  const { width: W, height: H } = pz;
  if (branch.count <= 8) {
    const line = branch.isRow
      ? grid.slice(branch.idx * W, (branch.idx + 1) * W)
      : Int8Array.from({ length: H }, (_, y) => grid[y * W + branch.idx]);
    const clue = branch.isRow ? pz.rows[branch.idx] : pz.cols[branch.idx];
    const placements = enumPlacements(line, clue, []);
    for (const pl of placements) {
      const g = grid.slice();
      const rd = new Uint8Array(H);
      const cd = new Uint8Array(W);
      if (branch.isRow) {
        rd[branch.idx] = 1;
        for (let x = 0; x < W; x++) { g[branch.idx * W + x] = pl[x]; cd[x] = 1; }
      } else {
        cd[branch.idx] = 1;
        for (let y = 0; y < H; y++) { g[y * W + branch.idx] = pl[y]; rd[y] = 1; }
      }
      const r = dfs(pz, g, rd, cd, best);
      if (r !== null) return r;
      if (budgetOut || stopPuzzle) return null;
    }
    return null;
  }
  // many placements: branch on a single cell of the most constrained line
  let cell = -1;
  if (branch.isRow) {
    for (let x = 0; x < W; x++) if (grid[branch.idx * W + x] === UNK) { cell = branch.idx * W + x; break; }
  } else {
    for (let y = 0; y < H; y++) if (grid[y * W + branch.idx] === UNK) { cell = y * W + branch.idx; break; }
  }
  if (cell < 0) return null;
  for (const v of [FIL, EMP]) {
    const g = grid.slice();
    g[cell] = v;
    const rd = new Uint8Array(H);
    const cd = new Uint8Array(W);
    rd[(cell / W) | 0] = 1;
    cd[cell % W] = 1;
    const r = dfs(pz, g, rd, cd, best);
    if (r !== null) return r;
    if (budgetOut || stopPuzzle) return null;
  }
  return null;
}

function solvePuzzle(pz) {
  const grid = new Int8Array(pz.width * pz.height);
  const best = { unk: Infinity, grid: grid.slice() };
  pzNodes0 = nodesUsed;
  pzSolves0 = solvesUsed;
  pzSolveCap = pz.width * pz.height <= 2200 ? PZ_SOLVE_CAP_SMALL : PZ_SOLVE_CAP_BIG;
  stopPuzzle = false;
  const solved = dfs(pz, grid, null, null, best);
  if (solved !== null) return solved;
  // best effort: the deepest propagated grid, unknowns written as empty
  return best.grid;
}

function gridText(pz, grid) {
  const out = [];
  for (let y = 0; y < pz.height; y++) {
    let row = '';
    for (let x = 0; x < pz.width; x++) row += grid[y * pz.width + x] === FIL ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const pz = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const grid = solvePuzzle(pz);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(pz, grid));
}
