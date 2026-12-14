import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const eslintConfig = new URL("../../eslint.config.js", import.meta.url).href;
const expression = "Expected an assignment or function call and instead saw an expression.";
const constSyntax = "'const' is available in ES6 (use 'esversion: 6') or Mozilla JS extensions (use moz).";
const jsFile = "src/lib/control.js";
const cssFile = "src/index.css";
const unknownTailwind = "Unknown @ rule: @tailwind.";

function finding(id, ruleId, message, file, line, column = 1) {
  return {
    ruleId,
    message: { text: message },
    properties: { id },
    locations: [{ physicalLocation: {
      artifactLocation: { uri: `file:///codacy/${file}` },
      region: { startLine: line, startColumn: column },
    } }],
  };
}

function run(name, version, results) {
  return {
    tool: { driver: { name: `${name} (reported by Codacy)`, version } },
    invocations: [{ executionSuccessful: true }],
    results,
  };
}

const jshint = results => run("Jshint", "2.12.0", results);
const csslint = results => run("Csslint", "1.0.5", results);
const stylelint = results => run("Stylelint", "13.7.2", results);

async function filter(t, tool, runs, { js = "export const result = input => input?.value;\n", css = "@tailwind base;\n", rule } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "worknest-sarif-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = rule === undefined ? "" : `, { files: [${JSON.stringify(jsFile)}], rules: { "no-unused-expressions": ${JSON.stringify(rule)} } }`;
  const files = {
    "eslint.config.mjs": `import config from ${JSON.stringify(eslintConfig)}; export default [...config${config}];`,
    [jsFile]: js,
    [cssFile]: css,
    "src/api/control.js": "export {};",
    "src/test/control.js": "export {};",
    "src/components/ui/image-helpers.js": "export {};",
  };
  for (const [file, source] of Object.entries(files)) {
    const path = join(dir, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, source);
  }
  const reportPath = join(dir, "results.sarif");
  const original = JSON.stringify({ runs }, null, 2);
  await writeFile(reportPath, original);
  const script = fileURLToPath(new URL(`./verify-${tool}-compat.mjs`, import.meta.url));
  const result = spawnSync(process.execPath, [script, reportPath], { cwd: dir, encoding: "utf8" });
  assert.ifError(result.error);
  const report = await readFile(reportPath, "utf8");
  return {
    success(expected) {
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(report).runs.flatMap(scan => scan.results.map(item => item.properties.id)), expected);
    },
    stopped(message) {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, message);
      assert.equal(report, original);
    },
  };
}

test("JSHint filters only located modern syntax confirmed by ESLint", async t => {
  const ambiguous = finding("multiple locations", "expr", expression, jsFile, 1);
  ambiguous.locations.push(...structuredClone(ambiguous.locations));
  const missing = finding("missing column", "expr", expression, jsFile, 1);
  delete missing.locations[0].physicalLocation.region.startColumn;
  const findings = [
    finding("const", "iterator", constSyntax, jsFile, 1),
    finding("optional chain", "expr", expression, jsFile, 1),
    finding("ordinary diagnostic", "asi", "Missing semicolon.", jsFile, 1),
    finding("unverified source line", "expr", expression, jsFile, 2),
    finding("unverified message", "expr", `${expression} (reworded)`, jsFile, 1),
    missing,
    ambiguous,
  ];
  const control = await filter(t, "jshint", [jshint(findings)], { js: 'export const result = input => input?.value;\n// ?.' });
  control.success(["ordinary diagnostic", "unverified source line", "unverified message", "missing column", "multiple locations"]);
});

test("JSHint leaves ambiguous expressions on the same line in the report", async t => {
  const control = await filter(t, "jshint", [jshint([finding("two expressions", "expr", expression, jsFile, 1)])], {
    js: "export const first = globalThis?.first; export const second = globalThis?.second;\n",
  });
  control.success(["two expressions"]);
});

test("ESLint blocks filtering for genuine expressions even with inline disables", async t => {
  for (const [label, source, line] of [
    ["ordinary violation", "const input = {};\ninput?.value;", 2],
    ["line disable", "const input = {};\n// eslint-disable-next-line no-unused-expressions\ninput?.value;", 3],
    ["block disable", "/* eslint-disable */\nconst input = {};\ninput?.value;", 3],
    ["inline configuration", '/* eslint no-unused-expressions: "off" */\nconst input = {};\ninput?.value;', 3],
  ]) {
    const control = await filter(t, "jshint", [jshint([finding(label, "expr", expression, jsFile, line)])], { js: source });
    control.stopped(/no-unused-expressions/);
  }
});

test("JSHint findings survive missing, weakened, or inline ESLint coverage", async t => {
  for (const rule of ["off", "warn", ["error", { allowShortCircuit: true }], ["error", { allowTernary: true }]]) {
    const control = await filter(t, "jshint", [jshint([finding("coverage", "expr", expression, jsFile, 1)])], { rule });
    control.success(["coverage"]);
  }
  const inline = await filter(t, "jshint", [jshint([finding("inline disable", "expr", expression, jsFile, 2)])], {
    js: "// eslint-disable-next-line no-unused-expressions\nexport const result = input => input?.value;\n",
  });
  inline.success(["inline disable"]);
});

test("CSSLint requires the exact start of a single valid Tailwind directive", async t => {
  const noColumn = finding("missing column", "CSSLint_errors", unknownTailwind, cssFile, 1);
  delete noColumn.locations[0].physicalLocation.region.startColumn;
  const ambiguous = finding("ambiguous span", "CSSLint_errors", unknownTailwind, cssFile, 1);
  ambiguous.locations[0].physicalLocation.region.endColumn = 5;
  const control = await filter(t, "tailwind", [csslint([
    finding("valid tailwind", "CSSLint_errors", unknownTailwind, cssFile, 1),
    finding("valid layer", "CSSLint_errors", "Unknown @ rule: @layer.", cssFile, 2),
    finding("wrong column", "CSSLint_errors", unknownTailwind, cssFile, 1, 2),
    finding("genuine syntax", "CSSLint_errors", "Unexpected token.", cssFile, 1),
    noColumn,
    ambiguous,
  ]), stylelint([finding("unrelated style warning", "Stylelint_example", "Unrelated warning", cssFile, 1)])], {
    css: "@tailwind base;\n@layer base { p { color: red; } }\n",
  });
  control.success(["wrong column", "genuine syntax", "missing column", "ambiguous span", "unrelated style warning"]);
});

test("CSSLint keeps mixed valid and invalid directives in either order", async t => {
  const control = await filter(t, "tailwind", [csslint([
    finding("invalid first", "CSSLint_errors", unknownTailwind, cssFile, 1),
    finding("invalid last", "CSSLint_errors", unknownTailwind, cssFile, 2),
    finding("invalid alone", "CSSLint_errors", unknownTailwind, cssFile, 3),
    finding("valid alone", "CSSLint_errors", unknownTailwind, cssFile, 4),
  ]), stylelint([])], {
    css: "@tailwind bogus; @tailwind base;\n@tailwind base; @tailwind bogus;\n@tailwind bogus;\n@tailwind base;\n",
  });
  control.success(["invalid first", "invalid last", "invalid alone"]);
});

test("Unexpected scanner versions, failed invocations, and broken validation leave SARIF intact", async t => {
  const unknown = run("Jshint", "2.99.0", []);
  (await filter(t, "jshint", [unknown])).stopped(/Expected successful Jshint/);
  const failed = csslint([]);
  failed.invocations.push({ executionSuccessful: false });
  (await filter(t, "tailwind", [stylelint([]), failed])).stopped(/Expected successful Csslint/);
  (await filter(t, "tailwind", [stylelint([]), csslint([])], { css: "@layer base {" })).stopped(/Unclosed block/);
  (await filter(t, "tailwind", [stylelint([
    finding("native exception failed", "Stylelint_at-rule-no-unknown", unknownTailwind, cssFile, 1),
  ]), csslint([])])).stopped(/did not honor/);
});
