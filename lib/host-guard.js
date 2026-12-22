/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// @ts-check
// ============================================================
// Host Guard — HTTP Host-header allowlist (report H4, DNS-Rebinding defense)
//
// Every CSRF/CORS check in the codebase only compares Origin === Host
// (same-origin). With DNS rebinding, an attacker domain resolves to
// 127.0.0.1, so Origin = http://attacker.com:4264 and Host = attacker.com:4264
// are "same-origin" → all guards pass → local mode RCE / enterprise session ride.
//
// This module maintains the authoritative set of HOSTNAMES the server will
// answer for, derived (safe-by-default) from:
//   1. loopback            — 127.0.0.1 / localhost / [::1]
//   2. explicit bind HOST  — when HOST is not 0.0.0.0 / :: (a concrete address)
//   3. NIC addresses       — non-internal IPv4/IPv6 of this machine (covers
//                            HOST=0.0.0.0 where the box listens on all ifaces)
//   4. QCLI_ALLOWED_HOSTS  — operator override (reverse-proxy / domain deploy)
//
// A Host header whose hostname is NOT in this set is rejected (421). This makes
// the existing Origin===Host checks meaningful: an attacker domain can no longer
// masquerade as same-origin.
// ============================================================
const os = require('os');

/**
 * Enumerate non-internal network interface addresses (hostname form).
 * @returns {string[]}
 */
function getInterfaceAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] || []) {
      if (ni.internal) continue;
      const fam = ni.family === 'IPv4' || ni.family === 4;
      const fam6 = ni.family === 'IPv6' || ni.family === 6;
      if (fam) out.push(String(ni.address).toLowerCase());
      else if (fam6) {
        const a = String(ni.address).toLowerCase();
        if (a !== '::1' && !a.startsWith('fe80')) out.push(a);
      }
    }
  }
  return out;
}

/**
 * Strip the port from a Host header value, returning the bare hostname
 * (lower-cased). Handles IPv6 "[::1]:port" and "host:port".
 * @param {string} [h]
 * @returns {string}
 */
function normalizeHostHeader(h) {
  if (!h) return '';
  const host = String(h).trim().toLowerCase();
  if (host.startsWith('[')) {
    const idx = host.indexOf(']');
    if (idx >= 0) return host.slice(0, idx + 1);
    return host;
  }
  const idx = host.indexOf(':');
  return idx >= 0 ? host.slice(0, idx) : host;
}

let _allowed = null;

/**
 * The authoritative set of allowed hostnames (cached for process lifetime).
 * @returns {Set<string>}
 */
function allowedHosts() {
  if (_allowed) return _allowed;
  const set = new Set();
  // ① loopback
  for (const h of ['127.0.0.1', 'localhost', '[::1]', '::1']) set.add(h);
  // ② explicit bind address (HOST not "all interfaces")
  const bind = process.env.HOST;
  if (bind && bind !== '0.0.0.0' && bind !== '::' && bind !== '*') {
    set.add(String(bind).toLowerCase());
  }
  // ③ NIC addresses (the addresses actually reachable when binding 0.0.0.0)
  for (const a of getInterfaceAddresses()) set.add(a);
  // ④ operator override (reverse proxy / domain)
  // 请求侧 hostAllowed 先经 normalizeHostHeader 剥端口；env 条目同样归一化，
  // 否则运维配 QCLI_ALLOWED_HOSTS=example.com:8443 永不匹配（静默 421）。
  const env = process.env.QCLI_ALLOWED_HOSTS;
  if (env) {
    for (const x of env.split(',')) {
      const t = normalizeHostHeader(x);
      if (t) set.add(t.toLowerCase());
    }
  }
  _allowed = set;
  return set;
}

/**
 * True if a Host header value is permitted.
 * @param {string} [hostHeader]
 * @returns {boolean}
 */
function hostAllowed(hostHeader) {
  const h = normalizeHostHeader(hostHeader);
  if (!h) return false; // missing Host is rejected (DNS-rebind attacks always send one)
  return allowedHosts().has(h);
}

/**
 * Express middleware: reject requests whose Host header is not allowed (421).
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function hostGuard(req, res, next) {
  if (!hostAllowed(req.headers && req.headers.host)) {
    return res.status(421).json({ error: 'Host header not allowed' });
  }
  return next();
}

module.exports = { hostGuard, hostAllowed, allowedHosts, normalizeHostHeader, resetAllowedHosts };

/** Test hook: clear the cached allowlist so env-driven tests can re-derive it. */
function resetAllowedHosts() { _allowed = null; }
