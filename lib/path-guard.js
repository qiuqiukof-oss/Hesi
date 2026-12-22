/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Path Guard — single source of truth for safe path resolution.
//
// Every file/sandbox boundary check in the codebase must funnel through
// here so that ONE implementation owns the symlink/junction escape defense
// (report H1). Previously isWithinRoots / isDeniedPath / safeResolve only
// did string-prefix comparison on the *requested* path; a symlink (or
// Windows junction) planted inside an allowed sandbox let an attacker read
// or write any file on the host via `fs.readFileSync`/`writeFileSync`
// following the link.
//
// resolveAndCheck() does:
//   1. path.resolve(base, target)            — normalize
//   2. prefix check on the REQUESTED path     — fail-closed (roots/deny)
//   3. fs.realpathSync.native(target)        — resolve symlinks/junctions
//      (for not-yet-existing write targets, realpath the parent dir)
//   4. prefix re-check on the REAL path       — fail-closed (roots/deny)
//   5. (writes) reject if any component is a symlink/junction
// ============================================================
const fs = require('fs');
const path = require('path');

const CI = process.platform === 'win32';

/**
 * True if `target` equals or sits beneath `root` (case-insensitive on Windows,
 * path.sep-terminated so sibling directories cannot prefix-match). Both args
 * must be absolute resolved paths. This mirrors the proven semantics of
 * routes/fs.js and avoids the BUG-3 sibling-directory prefix bypass.
 */
function withinOne(root, target) {
  if (CI) {
    const r = root.toLowerCase();
    const t = target.toLowerCase();
    return t === r || t.startsWith(r + path.sep);
  }
  return target === root || target.startsWith(root + path.sep);
}

/**
 * True if `target` equals or sits beneath one of `roots`.
 * @param {string[]} roots
 * @param {string} target
 * @returns {boolean}
 */
function withinRoots(roots, target) {
  const t = path.resolve(target);
  return (roots || []).some((r) => withinOne(path.resolve(r), t));
}

/**
 * True if `target` sits beneath (or equals) any of `deny` roots.
 * @param {string[]} deny
 * @param {string} target
 * @returns {boolean}
 */
function withinAny(deny, target) {
  const t = path.resolve(target);
  return (deny || []).some((d) => withinOne(path.resolve(d), t));
}

/**
 * True if any path component of `p` (between the filesystem root and the last
 * segment) is a symlink / junction. Used to harden writes against symlink
 * planting. The final segment is intentionally NOT checked here — it may not
 * exist yet (new file) and the realpath re-check (step 4) already guarantees
 * the *effective* location stays inside the sandbox.
 * @param {string} p
 * @returns {boolean}
 */
function hasSymlinkComponent(p) {
  const target = path.resolve(p);
  const segs = target.split(path.sep).filter(Boolean);
  // On Windows the first segment is the drive (e.g. "C:"); on POSIX the path
  // begins with "/" so the first meaningful segment starts at index 0.
  let prefix = CI ? segs[0] + path.sep : path.sep;
  for (let i = CI ? 1 : 0; i < segs.length - 1; i++) {
    prefix = path.join(prefix, segs[i]);
    try {
      if (fs.lstatSync(prefix).isSymbolicLink()) return true;
    } catch { /* missing intermediate — not a symlink we can observe */ }
  }
  return false;
}

/**
 * Resolve `target` against `base`, then validate the REAL (symlink-resolved)
 * location stays inside `roots` and outside every `deny` root.
 *
 * @param {string} target            — relative or absolute path from the client
 * @param {object} [opts]
 * @param {string} [opts.base]       — scope root; defaults to process.cwd()
 * @param {string[]} [opts.roots]    — allowed roots (defaults to [base])
 * @param {string[]} [opts.deny]     — always-rejected roots
 * @param {boolean} [opts.isWrite]   — if true, also refuse symlinked components
 * @returns {{ ok: boolean, reason?: string, code?: string, resolved?: string, real?: string }}
 */
function resolveAndCheck(target, opts = {}) {
  const base = opts.base || process.cwd();
  const roots = (opts.roots && opts.roots.length)
    ? opts.roots.map((r) => path.resolve(r))
    : [path.resolve(base)];
  const deny = (opts.deny || []).map((d) => path.resolve(d));

  let resolved;
  try {
    resolved = path.resolve(base, target);
  } catch {
    return { ok: false, reason: 'invalid path', code: 'invalid' };
  }

  // 1) fail-closed on the requested path (cheap, catches most abuse)
  if (!withinRoots(roots, resolved)) {
    return { ok: false, reason: 'path outside allowed roots', code: 'outside-roots' };
  }
  if (withinAny(deny, resolved)) {
    return { ok: false, reason: 'path is in a denied area', code: 'denied' };
  }

  // 2) resolve the REAL location (follows symlinks / Windows junctions).
  //    realpathSync.native is required on Windows so junctions resolve correctly.
  let real;
  try {
    real = fs.realpathSync.native(resolved);
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      // target doesn't exist yet (new file / new dir): realpath the parent,
      // then re-attach the (still-safe) basename.
      const parent = path.dirname(resolved);
      try {
        const realParent = fs.realpathSync.native(parent);
        real = path.join(realParent, path.basename(resolved));
      } catch {
        // parent also missing → fall back to resolved; step 4 re-validates
        real = resolved;
      }
    } else {
      return { ok: false, reason: `cannot resolve path: ${e && e.code ? e.code : e.message}`, code: 'resolve' };
    }
  }

  // 3) re-validate the REAL location (the actual bytes the syscall will touch)
  if (!withinRoots(roots, real)) {
    return { ok: false, reason: 'resolved path escapes allowed roots (symlink/junction)', code: 'outside-roots' };
  }
  if (withinAny(deny, real)) {
    return { ok: false, reason: 'resolved path lands in a denied area', code: 'denied' };
  }

  // 4) write hardening: refuse to create/overwrite through a symlink/junction
  if (opts.isWrite && hasSymlinkComponent(resolved)) {
    return { ok: false, reason: 'refusing to write through a symlink/junction', code: 'symlink' };
  }

  return { ok: true, resolved, real };
}

module.exports = { resolveAndCheck, withinRoots, withinAny, hasSymlinkComponent };
