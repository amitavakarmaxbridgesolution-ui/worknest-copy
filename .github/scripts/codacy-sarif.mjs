export function successfulRuns(report, name, version) {
  const expected = `Expected successful ${name} ${version} SARIF results.`;
  const runs = report.runs.filter(run => run.tool?.driver?.name === name);
  if (!runs.length) {
    const tools = report.runs.map(run => run.tool?.driver?.name ?? "<unnamed>");
    throw new Error(`${expected} No matching run. Reported tools: ${JSON.stringify([...new Set(tools)])}.`);
  }
  for (const [index, run] of runs.entries()) {
    const problems = [];
    if (run.tool.driver.version !== version) {
      problems.push(`reported version ${JSON.stringify(run.tool.driver.version) ?? "<missing>"}`);
    }
    if (!Array.isArray(run.results)) problems.push("missing or invalid results array");
    if (!Array.isArray(run.invocations) || !run.invocations.length) {
      problems.push("missing or invalid invocation records");
    } else if (run.invocations.some(invocation => invocation?.executionSuccessful !== true)) {
      problems.push("at least one invocation did not report executionSuccessful=true");
    }
    if (problems.length) throw new Error(`${expected} Matching run ${index + 1}: ${problems.join(", ")}.`);
  }
  return runs;
}

export function sourcePosition(result, run) {
  if (result.locations?.length !== 1 || result.relatedLocations?.length) return;
  const location = result.locations[0]?.physicalLocation;
  const artifact = location?.artifactLocation;
  const region = location?.region;
  if (typeof artifact?.uri !== "string" || artifact.uriBaseId !== undefined ||
      !Number.isSafeInteger(region?.startLine) || region.startLine < 1 ||
      !Number.isSafeInteger(region.startColumn) || region.startColumn < 1 ||
      region.charOffset !== undefined || region.byteOffset !== undefined ||
      (region.endLine !== undefined && region.endLine !== region.startLine) ||
      (region.endColumn !== undefined && region.endColumn !== region.startColumn)) return;
  if (artifact.index !== undefined && run.artifacts?.[artifact.index]?.location?.uri !== artifact.uri) return;

  const file = artifact.uri.replace(/^file:\/\/\/codacy\/|^\.\//, "");
  if (!/^[\w./-]+$/.test(file) || file.split("/").some(part => !part || part === "." || part === "..")) return;
  return { file, line: region.startLine, column: region.startColumn };
}
