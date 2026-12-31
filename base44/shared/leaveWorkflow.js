// Pure state transitions for the leave approval workflow:
//   team lead -> all project managers (in parallel) -> any one HR manager.
// HR may override the first two levels; requesters may cancel while pending.
// Nothing here reads or writes data. Callers save the returned fields with a
// single conditional write, so racing decisions can never be merged wrongly.
import { RequestError } from "./caller.js";
import { normalize } from "./leaveApprovers.js";

const NEXT_LEVEL = { team_lead: "manager", manager: "hr" };

const newRow = (level, approver, status, now) => ({
  level,
  approver_id: approver.employee_id,
  approver_name: approver.name,
  approver_email: approver.email,
  acting_as: "approver",
  status,
  remarks: "",
  assigned_at: status === "pending" ? now : "",
  decided_at: "",
});

const activate = (row, now) => ({ ...row, status: "pending", remarks: "", assigned_at: now });

const skip = (row) => ({ ...row, status: "skipped", remarks: "Approver is not available" });

// Grants read access. Both spellings are kept because access rules match exactly.
const approverEmails = (approvals) => [...new Set(
  approvals
    .filter((row) => row.status !== "skipped")
    .flatMap((row) => [row.approver_email, normalize(row.approver_email)]),
)];

const pack = (current_level, approvals) => ({
  current_level, approvals, approver_emails: approverEmails(approvals),
});

/** False for requests that predate the workflow or whose workflow data is unusable. */
export const isStarted = (request) => !!request.workflow_version
  && Array.isArray(request.approvals)
  && ["team_lead", "manager", "hr"].includes(request.current_level);

export function startWorkflow({ levels }, now) {
  const current = levels[0]?.level ?? "hr";
  const approvals = levels.flatMap(({ level, approvers }) =>
    approvers.map((a) => newRow(level, a, level === current ? "pending" : "waiting", now)));
  return { workflow_state: "in_progress", ...pack(current, approvals) };
}

/**
 * Brings the workflow up to date with who can act right now: approvers who left
 * are skipped, finished levels advance, and at the HR level the rows follow the
 * current HR managers.
 *
 * live.emails : Map of approver_id -> normalized email, for people able to act
 * live.hr     : current HR approvers
 */
function settle({ current_level: level, approvals: rows }, live, now) {
  let current = level;
  let approvals = rows;
  while (current !== "hr") {
    const here = current;
    approvals = approvals.map((row) =>
      (row.level === here && row.status === "pending" && !live.emails.has(row.approver_id) ? skip(row) : row));
    if (approvals.some((row) => row.level === here && row.status === "pending")) {
      return { current, approvals };
    }
    current = NEXT_LEVEL[here];
    const next = current;
    approvals = approvals.map((row) =>
      (row.level === next && row.status === "waiting" ? activate(row, now) : row));
  }

  const available = new Set(live.hr.map((a) => a.employee_id));
  approvals = approvals.map((row) => {
    if (row.level !== "hr") return row;
    if (!available.has(row.approver_id)) return row.status === "skipped" ? row : skip(row);
    return row.status === "pending" ? row : activate(row, now);
  });
  const known = new Set(approvals.filter((r) => r.level === "hr").map((r) => r.approver_id));
  const added = live.hr.filter((a) => !known.has(a.employee_id)).map((a) => newRow("hr", a, "pending", now));
  return { current, approvals: [...approvals, ...added] };
}

const isActor = (row, actor, live) => live.emails.get(row.approver_id) === actor.email
  || normalize(row.approver_email) === actor.email;

function refuseSecondApproval(approvals, actor, live) {
  if (approvals.some((row) => row.status === "approved" && isActor(row, actor, live))) {
    throw new RequestError(409, "You have already approved this request");
  }
}

function findActingRow(current, approvals, actor, live, now) {
  const mine = approvals.find((r) =>
    r.level === current && r.status === "pending" && live.emails.get(r.approver_id) === actor.email);
  if (mine) return { row: mine, approvals };

  refuseSecondApproval(approvals, actor, live);
  if (current === "hr" && live.hr.length === 0 && actor.isAdmin) {
    const row = {
      ...newRow("hr", { employee_id: actor.user_id, name: actor.name, email: actor.email }, "pending", now),
      acting_as: "admin_fallback",
    };
    return { row, approvals: [...approvals, row] };
  }
  if (approvals.some((r) => r.status === "waiting" && isActor(r, actor, live))) {
    throw new RequestError(403, "This request is still waiting for an earlier approval");
  }
  throw new RequestError(403, "You are not authorized to act on this request");
}

const isOpen = (row) => ["pending", "waiting"].includes(row.status);

const closeOpenRows = (approvals, status) =>
  approvals.map((row) => (isOpen(row) ? { ...row, status } : row));

const rejected = (level, approvals, approverId, now) => ({
  status: "rejected", workflow_state: "completed", completed_at: now, approver_id: approverId,
  ...pack(level, closeOpenRows(approvals, "not_required")),
});

// The level is kept as it was, so the claim can be undone if the deduction fails.
const finalizing = (level, approvals, approverId) => ({
  workflow_state: "finalizing", approver_id: approverId,
  ...pack(level, closeOpenRows(approvals, "not_required")),
});

/** Applies one approve / reject decision and returns the fields to save. */
export function decide(request, { action, remarks, actor, live, now }) {
  const settled = settle(request, live, now);
  const acting = findActingRow(settled.current, settled.approvals, actor, live, now);
  const status = action === "approve" ? "approved" : "rejected";
  const approvals = acting.approvals.map((row) =>
    (row === acting.row ? { ...row, status, remarks, decided_at: now } : row));

  if (action === "reject") {
    return rejected(settled.current, approvals, acting.row.approver_id, now);
  }
  if (settled.current === "hr") {
    return finalizing("hr", approvals, acting.row.approver_id);
  }
  // Whoever just approved must not be asked again as HR.
  const remaining = {
    ...live, hr: live.hr.filter((a) => a.employee_id !== acting.row.approver_id),
  };
  const next = settle({ current_level: settled.current, approvals }, remaining, now);
  return pack(next.current, next.approvals);
}

/** HR decides a request that is still with the team lead or managers. */
export function override(request, { decision, remarks, actor, live, now }) {
  // Judged on the saved level: if everyone before HR has left, overriding is how
  // HR moves the request on.
  const { current, approvals } = settle(request, live, now);
  if (request.current_level === "hr") {
    throw new RequestError(409, "This request is already with HR; approve or reject it instead");
  }
  const hr = live.hr.find((approver) => normalize(approver.email) === actor.email);
  if (!hr) {
    refuseSecondApproval(approvals, actor, live);
    throw new RequestError(403, "Only an eligible HR Manager can override this request");
  }
  const isMine = (row) => row.level === "hr" && row.approver_id === hr.employee_id;
  const withMine = approvals.some(isMine) ? approvals : [...approvals, newRow("hr", hr, "waiting", now)];
  const decided = withMine.map((row) => {
    if (isMine(row)) {
      return {
        ...row, acting_as: "hr_override", remarks, decided_at: now,
        status: decision === "approve" ? "approved" : "rejected",
      };
    }
    return row.level !== "hr" && isOpen(row) ? { ...row, status: "overridden" } : row;
  });
  return decision === "approve"
    ? finalizing(current, decided, hr.employee_id)
    : rejected(current, decided, hr.employee_id, now);
}

export const cancel = (request, { cancelledBy, reason, now }) => ({
  status: "cancelled",
  workflow_state: "completed",
  completed_at: now,
  cancelled_by: cancelledBy,
  cancellation_reason: reason,
  ...(isStarted(request) ? { approvals: closeOpenRows(request.approvals, "cancelled") } : {}),
});

/** Undoes a final approval or override whose balance deduction could not be made. */
export function reopen(request) {
  const level = request.current_level;
  const approvals = request.approvals
    .filter((row) => row.acting_as !== "admin_fallback")
    .map((row) => {
      const undo = row.status === "overridden"
        || (row.level === "hr" && ["approved", "not_required"].includes(row.status));
      return undo ? {
        ...row, acting_as: "approver", remarks: "", decided_at: "",
        status: row.level === level ? "pending" : "waiting",
      } : row;
    });
  return { workflow_state: "in_progress", approver_id: "", balance_id: "", ...pack(level, approvals) };
}
