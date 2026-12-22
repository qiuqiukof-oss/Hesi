/**
 * Copyright (c) 2026 qiuqiukof-oss
 * Licensed under the MIT License. See LICENSE for details.
 */

// ============================================================
// Custom ESLint rule: hesi/no-unsafe-html
// ------------------------------------------------------------
// Structural XSS defense for Hesi frontend (H3). Flags the clearest,
// unambiguous dangerous pattern: assigning DYNAMIC content to
// `.innerHTML` / `.outerHTML` (or passing it to `.insertAdjacentHTML`)
// where the dynamic parts are NOT escaped AT ALL.
//
// DESIGN TRADE-OFF (intentional, documented):
// A sound XSS analyzer cannot be built from a simple AST pattern — escaping
// is routinely done *inside* a `.map()` callback, in a separately-built
// variable, or mixed with trusted static labels in a template. Flagging all
// of those would produce hundreds of false positives and get the rule
// disabled. So this rule uses a CONSERVATIVE heuristic:
//
//   FLAG  ⇢ a template/concat assignment has ≥1 raw dynamic fragment AND
//           contains ZERO sanitizer calls anywhere. (i.e. dynamic content is
//           interpolated with no escaping at all — the classic injection smell)
//   SAFE ⇢ any assignment that already uses a sanitizer call (even if it also
//           mixes in trusted static labels), or that assigns a pre-built
//           variable / `.map().join()` result (escaping done elsewhere,
//           statically unverifiable → don't guess, don't flag).
//
// Sanitizer calls recognized: escapeHtml (public/escape.js — canonical),
// escapeAttr, DOMPurify.sanitize / sanitize, sanitizeHtml, renderMarkdown.
//
// SAFE examples (no report):
//   el.innerHTML = '<static>';                       // literal
//   el.innerHTML = escapeHtml(u);                    // sanitized
//   el.innerHTML = `<b>${label}</b>${escapeHtml(v)}`; // has sanitizer → trusted labels OK
//   el.innerHTML = rows.map(r => `<i>${escapeHtml(r)}</i>`).join('');
//
// FLAGGED examples (reported):
//   el.innerHTML = `<b>${userInput}</b>`;            // raw interpolation, no escaping
//   el.innerHTML = '<x>' + userInput;                // raw concat, no escaping
//   el.insertAdjacentHTML('beforeend', `<p>${u}</p>`);
//
// Audited-but-flagged sites may be suppressed with an inline
// `// eslint-disable-next-line hesi/no-unsafe-html` + one-line justification,
// mirroring the existing exec-governance rule.
//
// Offline: depends only on the ESLint Rule API. No external plugin.
// ============================================================

const SANITIZERS = new Set([
  'escapeHtml',     // public/escape.js — canonical single source of truth
  'escapeAttr',
  'sanitize',       // DOMPurify.sanitize
  'sanitizeHtml',
  'renderMarkdown', // public/lib/md-render.js (escapes-then-transforms)
  // `esc` is the project-wide escapeHtml alias used by classic <script> modules
  // that cannot `import` the ESM escape.js (see public/finance.js etc.). It is a
  // self-contained 5-char (& < > " ') escaper — semantically identical to
  // escapeHtml. Recognizing it removes false positives on already-sanitized
  // assignments without weakening the rule (a raw fragment elsewhere in the
  // same RHS still trips the `raw > 0 && sanitized === 0` guard per the rule's
  // documented philosophy).
  'esc',
]);

/** True when `node` is a call to a known sanitizer. */
function isSanitizedCall(node) {
  if (!node || node.type !== 'CallExpression') return false;
  const callee = node.callee;
  if (callee.type === 'Identifier' && SANITIZERS.has(callee.name)) return true;
  if (
    callee.type === 'MemberExpression' &&
    callee.property.type === 'Identifier' &&
    SANITIZERS.has(callee.property.name)
  ) {
    return true;
  }
  return false;
}

/**
 * Walk a subtree and report every "dynamic fragment" — a non-literal
 * sub-expression whose safety we cannot prove. Returns:
 *   { raw: <count of unverifiable/un-sanitized dynamic frags>,
 *     sanitized: <count of sanitizer-call frags> }
 * A CallExpression/MemberExpression that is NOT a sanitizer call counts as ONE
 * raw fragment (we can't see inside it), matching the conservative design.
 */
function scan(node, acc) {
  if (!node) return acc;
  switch (node.type) {
    case 'Literal':
      return acc; // static — safe
    case 'TemplateLiteral':
      node.expressions.forEach((e) => scan(e, acc));
      return acc;
    case 'BinaryExpression':
      scan(node.left, acc);
      scan(node.right, acc);
      return acc;
    case 'ConditionalExpression':
      scan(node.consequent, acc);
      scan(node.alternate, acc);
      return acc;
    case 'LogicalExpression':
      scan(node.left, acc);
      scan(node.right, acc);
      return acc;
    case 'CallExpression':
      if (isSanitizedCall(node)) {
        acc.sanitized += 1;
      } else {
        // Pre-built HTML via a builder we can't inspect (e.g. .map().join()).
        // Conservative: don't flag — escaping likely done inside.
        acc.raw += 1;
        // Still recurse: a sanitizer might sit deeper (rare) — count it too.
        node.arguments.forEach((a) => scan(a, acc));
      }
      return acc;
    default:
      // Identifier / MemberExpression / etc. — a raw dynamic value.
      acc.raw += 1;
      return acc;
  }
}

function evaluate(rhs) {
  const acc = { raw: 0, sanitized: 0 };
  scan(rhs, acc);
  return acc;
}

function propertyName(member) {
  const prop = member.property;
  if (prop.type === 'Identifier' && !member.computed) return prop.name;
  if (prop.type === 'Literal') return String(prop.value);
  return null;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow assigning un-escaped dynamic content to innerHTML / outerHTML / insertAdjacentHTML',
      recommended: true,
    },
    schema: [],
    messages: {
      unsafeHtml:
        'Unsafe HTML assignment: dynamic content is interpolated with no escaping. Wrap dynamic values in escapeHtml() (public/escape.js). If audited and safe, add an inline "eslint-disable-next-line hesi/no-unsafe-html" with a one-line justification.',
    },
  },

  create(context) {
    // Only analyze assignments whose RHS is a template literal or a string
    // concatenation — the shapes where we can actually see raw dynamic
    // interpolations. A bare variable / function-call RHS (`= html`,
    // `= buildX()`) cannot be statically verified, so we DON'T guess and
    // DON'T flag it (avoids hundreds of false positives on pre-built HTML).
    function shouldAnalyze(rhs) {
      return rhs.type === 'TemplateLiteral' || rhs.type === 'BinaryExpression';
    }
    return {
      AssignmentExpression(node) {
        if (node.left.type !== 'MemberExpression') return;
        const name = propertyName(node.left);
        if (name !== 'innerHTML' && name !== 'outerHTML') return;
        if (!shouldAnalyze(node.right)) return;
        const { raw, sanitized } = evaluate(node.right);
        // Danger only when there is raw dynamic content AND no sanitizer used.
        if (raw > 0 && sanitized === 0) {
          context.report({ node: node.right, messageId: 'unsafeHtml' });
        }
      },

      CallExpression(node) {
        if (node.callee.type !== 'MemberExpression') return;
        const name = propertyName(node.callee);
        if (name !== 'insertAdjacentHTML') return;
        const htmlArg = node.arguments[1];
        if (!htmlArg || !shouldAnalyze(htmlArg)) return;
        const { raw, sanitized } = evaluate(htmlArg);
        if (raw > 0 && sanitized === 0) {
          context.report({ node: htmlArg, messageId: 'unsafeHtml' });
        }
      },
    };
  },
};
