import { readFile, writeFile } from "node:fs/promises";
import postcss from "postcss";
import { sourcePosition, successfulRuns } from "./codacy-sarif.mjs";

const reportPath = process.argv[2];
if (!reportPath) throw new Error("Expected a Codacy SARIF file.");

const inputPath = "src/index.css";
const source = await readFile(inputPath, "utf8");
const root = postcss.parse(source, { from: inputPath });
const directives = new Map();

root.walkAtRules(node => {
  const { line, column } = node.source.start;
  const sameLine = directives.get(line) ?? [];
  const isTailwind = node.name === "tailwind" &&
    ["base", "components", "utilities"].includes(node.params) &&
    !node.nodes && source[node.source.end.offset - 1] === ";";
  const isBaseLayer = node.name === "layer" && node.params === "base" && node.nodes;
  sameLine.push({ name: node.name, column, valid: node.parent === root && Boolean(isTailwind || isBaseLayer) });
  directives.set(line, sameLine);
});

function verifiedDirective(result, run) {
  const position = sourcePosition(result, run);
  if (position?.file !== inputPath) return;
  const nodes = directives.get(position.line) ?? [];
  // CSSLint can report a column of 1 for the entire line. Keep findings
  // when more than one at-rule on that line could be the reported directive.
  if (nodes.length === 1 && nodes[0].valid && nodes[0].column === position.column) return nodes[0].name;
}

const report = JSON.parse(await readFile(reportPath, "utf8"));
const stylelint = successfulRuns(report, "Stylelint (reported by Codacy)", "13.7.2");
const csslint = successfulRuns(report, "Csslint (reported by Codacy)", "1.0.5");

if (stylelint.some(run => run.results?.some(result =>
  result.ruleId === "Stylelint_at-rule-no-unknown" && verifiedDirective(result, run)
))) {
  throw new Error("Stylelint did not honor the native Tailwind directive exceptions.");
}

let removed = 0;
for (const run of csslint) {
  // CSSLint emits unknown directives as parser errors, which its native
  // ignore options cannot scope. Remove only exact messages at verified nodes.
  const results = run.results ?? [];
  run.results = results.filter(result => {
    const name = verifiedDirective(result, run);
    return !name || result.ruleId !== "CSSLint_errors" ||
      result.message?.text !== `Unknown @ rule: @${name}.`;
  });
  removed += results.length - run.results.length;
}

await writeFile(reportPath, JSON.stringify(report));
console.log("Stylelint accepted the Tailwind directives. Removed %d legacy CSSLint diagnostics.", removed);
