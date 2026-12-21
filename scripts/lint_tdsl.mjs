#!/usr/bin/env node
/**
 * Static linter for `.tdsl` Tree-DSL bidding systems (ported from ed2k/bid `lint_dsl.py`).
 *
 * Checks:
 *   1. Unknown `ON <call>: GOTO <target>` transitions
 *   2. Unreachable `NODE` definitions from `root`
 *   3. Exact duplicate rule bodies within a node
 *   4. Reused `ruleId` within a node (warning for distinct variants; hard issue for polarity conflicts)
 *   5. Contradicted conditions inside a single rule (e.g. `hcp >= 15, hcp <= 14` or `==` clashes)
 *   6. Priority shadowing (same call, superset guard conditions, >= priority)
 *
 * Usage:
 *   node scripts/lint_tdsl.mjs web/assets/systems/brill_minus.tdsl ...
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const { parseTreeDsl, FALLBACK_NODE_NAME } = await import(
  pathToFileURL(path.join(ROOT, "web/tdsl.js")).href
);

function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function condTupleKey(c) {
  return `${c.key}|${c.op}|${String(c.value)}`;
}

function isSuperset(aSet, bSet) {
  for (const x of bSet) {
    if (!aSet.has(x)) return false;
  }
  return true;
}

export function lintNodeRules(rules) {
  const issues = [];
  const warnings = [];

  const views = rules.map((r, idx) => {
    const condKeys = r.conditions.map(condTupleKey);
    const condSet = new Set(condKeys);
    const bodyKey = JSON.stringify([
      r.ruleId,
      r.callToken,
      r.priority,
      Boolean(r.isNegative),
      condKeys,
    ]);
    return { ...r, idx, condKeys, condSet, bodyKey };
  });

  // 1. Exact duplicate rule bodies
  const bodyCounts = new Map();
  for (const r of views) {
    bodyCounts.set(r.bodyKey, (bodyCounts.get(r.bodyKey) || 0) + 1);
  }
  for (const [bodyKey, count] of bodyCounts.entries()) {
    if (count > 1) {
      const [ruleId, callToken] = JSON.parse(bodyKey);
      issues.push(`duplicate rule body (${count}x): ${ruleId} -> ${callToken}`);
    }
  }

  // 2. Reused ruleId & polarity conflicts
  const byId = new Map();
  for (const r of views) {
    const list = byId.get(r.ruleId) || [];
    list.push(r);
    byId.set(r.ruleId, list);
  }
  for (const [rid, group] of [...byId.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const distinctBodies = new Set(group.map((r) => r.bodyKey));
    if (distinctBodies.size > 1) {
      warnings.push(`rule_id reused with different bodies: ${rid} (${group.length} variants)`);
    }
    const polarities = new Map();
    for (const r of group) {
      const guardKey = `${r.callToken}|${[...r.condSet].sort().join(",")}`;
      const set = polarities.get(guardKey) || new Set();
      set.add(Boolean(r.isNegative));
      polarities.set(guardKey, set);
    }
    for (const [guardKey, pols] of polarities.entries()) {
      if (pols.size > 1) {
        const call = guardKey.split("|", 1)[0];
        issues.push(`polarity conflict on ${rid}: same guard and call (${call}) declared both NOT and positive`);
      }
    }
  }

  // 3. Contradicted conditions inside one rule
  for (const r of views) {
    const byKey = new Map();
    for (const c of r.conditions) {
      const list = byKey.get(c.key) || [];
      list.push(c);
      byKey.set(c.key, list);
    }
    for (const [key, checks] of byKey.entries()) {
      const gte = checks.filter((c) => c.op === ">=" && isNum(c.value)).map((c) => c.value);
      const gt = checks.filter((c) => c.op === ">" && isNum(c.value)).map((c) => c.value);
      const lte = checks.filter((c) => c.op === "<=" && isNum(c.value)).map((c) => c.value);
      const lt = checks.filter((c) => c.op === "<" && isNum(c.value)).map((c) => c.value);
      if (gte.length && lte.length && Math.min(...lte) < Math.max(...gte)) {
        issues.push(`contradicted conditions in ${r.ruleId}: ${key} >= ${Math.max(...gte)} with ${key} <= ${Math.min(...lte)}`);
      }
      if (gt.length && lt.length && Math.min(...lt) <= Math.max(...gt)) {
        issues.push(`contradicted conditions in ${r.ruleId}: ${key} > ${Math.max(...gt)} with ${key} < ${Math.min(...lt)}`);
      }
      if (gte.length && lt.length && Math.min(...lt) <= Math.max(...gte)) {
        issues.push(`contradicted conditions in ${r.ruleId}: ${key} >= ${Math.max(...gte)} with ${key} < ${Math.min(...lt)}`);
      }
      if (gt.length && lte.length && Math.min(...lte) <= Math.max(...gt)) {
        issues.push(`contradicted conditions in ${r.ruleId}: ${key} > ${Math.max(...gt)} with ${key} <= ${Math.min(...lte)}`);
      }
      const eqs = new Set(checks.filter((c) => c.op === "==").map((c) => String(c.value)));
      if (eqs.size > 1) {
        issues.push(`contradicted conditions in ${r.ruleId}: ${key} == multiple values [${[...eqs].sort().join(", ")}]`);
      }
      for (const c of checks) {
        if (c.op === "==" && isNum(c.value)) {
          if (gte.length && c.value < Math.max(...gte)) {
            issues.push(`contradicted conditions in ${r.ruleId}: ${key} == ${c.value} below ${key} >= ${Math.max(...gte)}`);
          }
          if (lte.length && c.value > Math.min(...lte)) {
            issues.push(`contradicted conditions in ${r.ruleId}: ${key} == ${c.value} above ${key} <= ${Math.min(...lte)}`);
          }
          if (gt.length && c.value <= Math.max(...gt)) {
            issues.push(`contradicted conditions in ${r.ruleId}: ${key} == ${c.value} not above ${key} > ${Math.max(...gt)}`);
          }
          if (lt.length && c.value >= Math.min(...lt)) {
            issues.push(`contradicted conditions in ${r.ruleId}: ${key} == ${c.value} not below ${key} < ${Math.min(...lt)}`);
          }
        }
      }
    }
  }

  // 4. Priority shadowing (same call & polarity; weak guard is strict superset of strong guard with <= priority)
  const ordered = [...views].sort((a, b) => b.priority - a.priority || a.idx - b.idx);
  for (let i = 0; i < ordered.length; i += 1) {
    const strong = ordered[i];
    for (let j = i + 1; j < ordered.length; j += 1) {
      const weak = ordered[j];
      if (strong.callToken !== weak.callToken || Boolean(strong.isNegative) !== Boolean(weak.isNegative)) continue;
      if (strong.bodyKey === weak.bodyKey) continue;
      if (weak.condSet.size > strong.condSet.size && isSuperset(weak.condSet, strong.condSet) && strong.priority >= weak.priority) {
        issues.push(
          `rule ${weak.ruleId} is shadowed by ${strong.ruleId} (same call ${weak.callToken}, subsumed conditions, prio ${strong.priority} >= ${weak.priority})`,
        );
      }
    }
  }

  return { issues, warnings };
}

export function lintTdslText(text) {
  const tree = parseTreeDsl(text);
  const issues = [];
  const warnings = [];

  // BFS reachability from rootName
  const visited = new Set();
  const queue = tree.nodes.has(tree.rootName) ? [tree.rootName] : [];
  while (queue.length) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    const node = tree.nodes.get(cur);
    for (const [tok, tgt] of node.transitions.entries()) {
      if (tgt === FALLBACK_NODE_NAME || tgt.includes("::")) continue;
      if (!tree.nodes.has(tgt)) {
        issues.push(`[${cur}] ON ${tok}: unknown target node ${JSON.stringify(tgt)}`);
      } else if (!visited.has(tgt)) {
        queue.push(tgt);
      }
    }
  }

  for (const nodeName of tree.nodes.keys()) {
    if (!visited.has(nodeName)) {
      warnings.push(`unreachable node from ${tree.rootName}: ${nodeName}`);
    }
  }

  for (const [nodeName, node] of tree.nodes.entries()) {
    const { issues: nIssues, warnings: nWarnings } = lintNodeRules(node.rules || []);
    for (const msg of nIssues) issues.push(`[${nodeName}] ${msg}`);
    for (const msg of nWarnings) warnings.push(`[${nodeName}] ${msg}`);
  }

  return { issues, warnings, nodeCount: tree.nodeCount };
}

export function lintTdslFile(filePath) {
  const text = fs.readFileSync(filePath, "utf8");
  return lintTdslText(text);
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] || "").href;
if (isMain) {
  const args = process.argv.slice(2);
  const targets = args.length
    ? args
    : [
        path.join(ROOT, "web/assets/systems/brill_minus.tdsl"),
        path.join(ROOT, "web/assets/systems/precision.tdsl"),
        path.join(ROOT, "web/assets/systems/blue_club.tdsl"),
      ];
  let failed = false;
  for (const t of targets) {
    const { issues, warnings, nodeCount } = lintTdslFile(t);
    const rel = path.relative(ROOT, t) || t;
    console.log(`${rel} (${nodeCount} nodes): ${issues.length} issue(s), ${warnings.length} warning(s)`);
    for (const iss of issues) console.log(`  - ${iss}`);
    for (const w of warnings.slice(0, 20)) console.log(`  · ${w}`);
    if (warnings.length > 20) console.log(`  · ... and ${warnings.length - 20} more warning(s)`);
    if (issues.length) failed = true;
  }
  process.exit(failed ? 1 : 0);
}
