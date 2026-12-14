export function successfulRuns(report, name, version) {
  const runs = report.runs.filter(run => run.tool?.driver?.name === name);
  if (!runs.length || runs.some(run =>
    run.tool.driver.version !== version || !Array.isArray(run.results) ||
    !run.invocations?.length || run.invocations.some(invocation => invocation.executionSuccessful !== true)
  )) {
    throw new Error(`Expected successful ${name} ${version} SARIF results.`);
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
