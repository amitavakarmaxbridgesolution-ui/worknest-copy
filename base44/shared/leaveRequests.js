// Reading and saving leave requests, shared by the decision and cancellation
// functions.
import { RequestError, findEmployeeByEmail, nullOn, requireId } from "./caller.js";
import { normalize } from "./leaveApprovers.js";
import { isStarted } from "./leaveWorkflow.js";

const MAX_ATTEMPTS = 8;
const MAX_REMARKS = 2000;

export const summary = (request) => ({
  request_id: request.id, status: request.status, current_level: request.current_level ?? null,
});

export const statusText = (status) => status.replace(/_/g, " ");

export function readRemarks(value, requiredAs) {
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new RequestError(400, "Remarks must be text");
  }
  const remarks = (value ?? "").trim();
  if (requiredAs && !remarks) throw new RequestError(400, `${requiredAs} must be provided`);
  if (remarks.length > MAX_REMARKS) throw new RequestError(400, "Remarks are too long");
  return remarks;
}

// Saves only if nobody changed the request since it was read. Base44 re-checks
// these conditions at write time because the query names a single id.
export async function commit(entities, request, changes) {
  const version = request.workflow_version ?? null;
  const next = { ...changes, workflow_version: (version ?? 0) + 1 };
  const { updated } = await entities.LeaveRequest.updateMany(
    { id: request.id, status: request.status, workflow_version: version }, { $set: next },
  );
  return updated === 1 ? { ...request, ...next } : null;
}

/** Runs `attempt` on fresh data until its result is saved without a conflict. */
export async function withRequest(entities, requestId, attempt) {
  requireId(requestId, "request_id");
  for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
    const request = await entities.LeaveRequest.get(requestId).catch(nullOn(404));
    if (!request) throw new RequestError(404, "Leave request not found");
    const result = await attempt(request);
    if (result) return result;
    // Someone else saved first: wait briefly, then decide again on fresh data.
    await new Promise((resolve) => { setTimeout(resolve, 20 + Math.random() * 60 * (i + 1)); });
  }
  throw new RequestError(409, "This request is busy, please try again");
}

export async function isRequester(entities, request, user) {
  const employee = request.employee_id
    ? await entities.Employee.get(request.employee_id).catch(nullOn(404)) : null;
  return normalize(employee?.work_email ?? request.employee_email) === normalize(user.email);
}

/** Loads the employee the leave belongs to and refuses anyone acting on their own. */
export async function loadRequester(entities, request, user) {
  const byId = request.employee_id
    ? await entities.Employee.get(request.employee_id).catch(nullOn(404)) : null;
  const employee = byId ?? await findEmployeeByEmail(entities, request.employee_email);
  const own = [employee.work_email, request.employee_email].map(normalize);
  if (own.includes(normalize(user.email))) {
    throw new RequestError(403, "You cannot decide on your own leave request");
  }
  // Older requests could be created freely, so their two identities may disagree.
  if (!isStarted(request) && own[0] !== own[1]) {
    throw new RequestError(409, "The employee details on this request do not match");
  }
  return employee;
}
