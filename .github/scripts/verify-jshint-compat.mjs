import { readFile, writeFile } from "node:fs/promises";
import { relative, sep } from "node:path";
import { ESLint } from "eslint";
import { modernJavaScriptFiles } from "../../eslint.config.js";
import { sourcePosition, successfulRuns } from "./codacy-sarif.mjs";

const reportPath = process.argv[2];
if (!reportPath) throw new Error("Expected a Codacy SARIF file.");

const report = JSON.parse(await readFile(reportPath, "utf8"));
const jshintRuns = successfulRuns(report, "Jshint (reported by Codacy)", "2.12.0");
const parsedFiles = new Map();

const compatibilityEvidence = {
  create({ sourceCode, physicalFilename }) {
    const syntax = new Map();
    const chains = new Map();
    const inlineConfig = sourceCode.getAllComments().some(comment =>
      /^\s*eslint(?:\s|$|-(?:disable|enable)\b)/.test(comment.value)
    );
    parsedFiles.set(physicalFilename, { syntax, chains, inlineConfig });

    function mark(feature, line) {
      if (!syntax.has(line)) syntax.set(line, new Set());
      syntax.get(line).add(feature);
    }

    function atStart(feature, node) {
      mark(feature, node.loc.start.line);
    }

    return {
      VariableDeclaration(node) {
        if (node.kind === "const") atStart("const", node);
      },
      ForOfStatement(node) {
        atStart("for of", node);
      },
      ":matches(ClassDeclaration, ClassExpression)"(node) {
        atStart("class", node);
      },
      ":matches(ArrayPattern, ObjectPattern)"(node) {
        atStart("destructuring binding", node);
        // The adapter can attribute a multiline parameter to its function's first line.
        if (node.parent.params?.includes(node)) atStart("destructuring binding", node.parent);
      },
      Property(node) {
        if (node.shorthand && node.parent.type === "ObjectExpression") atStart("object short notation", node);
      },
      ChainExpression(node) {
        const expressionOwner = sourceCode.getAncestors(node).findLast(ancestor =>
          /(?:Statement|Declaration|VariableDeclarator|ArrowFunctionExpression)$/.test(ancestor.type)
        );
        if (!expressionOwner) return;
        for (const token of sourceCode.getTokens(node).filter(token => token.type === "Punctuator" && token.value === "?.")) {
          const line = token.loc.start.line;
          if (!chains.has(line)) chains.set(line, new Set());
          chains.get(line).add(expressionOwner);
        }
      },
    };
  },
};

const eslint = new ESLint({
  allowInlineConfig: false,
  overrideConfig: {
    plugins: { compatibility: { rules: { evidence: compatibilityEvidence } } },
    rules: { "compatibility/evidence": "error" },
  },
});
const lintResults = await eslint.lintFiles(modernJavaScriptFiles);
if (lintResults.length === 0 || lintResults.some(result => result.errorCount > 0)) {
  const formatter = await eslint.loadFormatter("stylish");
  console.error(formatter.format(lintResults));
  throw new Error("Modern JavaScript ESLint validation failed.");
}

const coveredFiles = new Map(await Promise.all(lintResults.map(async result => {
  const file = relative(process.cwd(), result.filePath).split(sep).join("/");
  const config = await eslint.calculateConfigForFile(result.filePath);
  const rule = config?.rules?.["no-unused-expressions"];
  const expressionCoverage = Array.isArray(rule) && rule[0] === 2 && rule.slice(1).every(options =>
    options && typeof options === "object" && Object.values(options).every(value => value === false)
  );
  const evidence = parsedFiles.get(result.filePath);
  if (!evidence || evidence.inlineConfig || config?.processor || result.suppressedMessages?.length) return [file, null];
  return [file, { ...evidence, expressionCoverage }];
})));

const es6Diagnostic =
  /^'(const|for of|class|destructuring binding|object short notation)' is available in ES6 \(use 'esversion: 6'\) or Mozilla JS extensions \(use moz\)\.$/;
const expressionDiagnostic = "Expected an assignment or function call and instead saw an expression.";

function isSuperseded(result, run) {
  const position = sourcePosition(result, run);
  // This pinned JSHint adapter reports line-level locations at column 1.
  if (position?.column !== 1) return false;
  const evidence = coveredFiles.get(position.file);
  if (!evidence) return false;

  const message = result.message?.text ?? "";
  if (result.ruleId === "iterator") {
    const feature = es6Diagnostic.exec(message)?.[1];
    return evidence.syntax.get(position.line)?.has(feature) === true;
  }
  return result.ruleId === "expr" &&
    message === expressionDiagnostic &&
    evidence.expressionCoverage && evidence.chains.get(position.line)?.size === 1 &&
    [...evidence.chains.get(position.line)][0].loc.start.line === position.line;
}

let removed = 0;
for (const run of jshintRuns) {
  // Only the parser diagnostics replaced by ESLint qualify. Keep formatting
  // findings, real JSHint violations, and all other scanner runs in the upload.
  const results = run.results ?? [];
  run.results = results.filter(result => !isSuperseded(result, run));
  removed += results.length - run.results.length;
}
await writeFile(reportPath, JSON.stringify(report));
console.log("ESLint validated %d files. Removed %d superseded JSHint diagnostics.", coveredFiles.size, removed);
