import { RequestError, requireId, requireUser } from "../../shared/caller.js";
import {
  byIds, canApprove, findLeaveApprovers, isSamePerson, normalize,
} from "../../shared/leaveApprovers.js";
import { notifyLeaveChange } from "../../shared/leaveNotifications.js";
import { deductOnce, findBalance, leaveDays } from "../../shared/leaveBalance.js";
import {
  commit, isRequester, loadRequester, readRemarks, statusText, summary, withRequest,
} from "../../shared/leaveRequests.js";
import {
  cancel, decide, isStarted, override, reopen, startWorkflow,
} from "../../shared/leaveWorkflow.js";

// start: hand a request that predates the workflow to its approvers, deciding nothing
const ACTIONS = ["approve", "reject", "override", "cancel", "start"];
// Actions that must be explained, and what the explanation is called.
const EXPLAIN = { reject: "Remarks", override: "Remarks", cancel: "A cancellation reason" };

async function loadLive(entities, request, employee) {
  const rows = request.approvals.filter((row) => row.acting_as !== "admin_fallback");
  const people = await byIds(entities.Employee, rows.map((row) => row.approver_id));
  const approvedIds = new Set(rows.filter((r) => r.status === "approved").map((r) => r.approver_id));
  const approved = people.filter((person) => approvedIds.has(person.id));
  const { levels } = await findLeaveApprovers(entities, employee, approved);
  const hr = levels.find(({ level }) => level === "hr")?.approvers ?? [];
  const able = people.filter((person) => canApprove(person) && !isSamePerson(person, employee));
  return {
    hr,
    emails: new Map([
      ...able.map((person) => [person.id, normalize(person.work_email)]),
      ...hr.map((approver) => [approver.employee_id, normalize(approver.email)]),
    ]),
  };
}

/** Completes an HR approval. Safe to repeat after a crash or a double click. */
async function finalize(entities, request) {
  const days = request.balance_id ? request.days : 0;
  if (request.balance_id) {
    const failure = await deductOnce(entities, {
      balanceId: request.balance_id, requestId: request.id, attempt: request.workflow_version, days,
    });
    if (failure) {
      await commit(entities, request, reopen(request));
      throw failure;
    }
  }
  const saved = await commit(entities, request, {
    status: "approved", workflow_state: "completed", days_deducted: days,
    completed_at: new Date().toISOString(),
  });
  if (saved) return saved;
  const latest = await entities.LeaveRequest.get(request.id);
  if (latest.status === "approved") return latest;
  throw new RequestError(409, "This request changed while it was being finalized, please try again");
}

// Requests created before this workflow have no approvals yet. Acting on one
// routes it through the same approval chain; it can never skip a level.
const nameOf = (employee) => `${employee.first_name || ""} ${employee.last_name || ""}`.trim();

async function startExisting(entities, request, employee, user) {
  const approvers = await findLeaveApprovers(entities, employee);
  const email = normalize(user.email);
  const isApprover = approvers.levels.some((l) => l.approvers.some((a) => normalize(a.email) === email));
  if (!isApprover && user.role !== "admin") {
    throw new RequestError(403, "You are not authorized to act on this request");
  }
  return commit(entities, request, {
    employee_id: employee.id,
    employee_name: nameOf(employee),
    days: leaveDays(request),
    ...startWorkflow(approvers, new Date().toISOString()),
  });
}

async function attempt(entities, user, { request, action, decision, remarks, announce }) {
  if (request.status !== "pending") {
    throw new RequestError(409, action === "cancel" && request.status === "approved"
      ? "Approved leave cannot be cancelled here; request its cancellation instead"
      : `This request is already ${statusText(request.status)}`);
  }
  const now = new Date().toISOString();
  if (isStarted(request) && request.workflow_state === "finalizing") {
    if (decision === "approve") {
      const requester = await loadRequester(entities, request, user);
      const isHr = request.approvals.some(
        (row) => row.level === "hr" && normalize(row.approver_email) === normalize(user.email));
      const canResume = isHr || (user.role === "admin"
        && (await findLeaveApprovers(entities, requester)).needs_admin);
      if (canResume) return finalize(entities, request);
    }
    throw new RequestError(409, "This request is already being approved");
  }
  if (action === "cancel") {
    if (user.role !== "admin" && !(await isRequester(entities, request, user))) {
      throw new RequestError(403, "You can only cancel your own leave request");
    }
    const saved = await commit(entities, request, cancel(request, {
      cancelledBy: user.email, reason: remarks, now,
    }));
    return saved;
  }

  const employee = await loadRequester(entities, request, user);
  if (!isStarted(request)) {
    const started = await startExisting(entities, request, employee, user);
    if (!started) return null;
    if (action === "start") return { ...started, routed: true };
    try {
      return await attempt(entities, user, {
        request: started, action, decision, remarks, announce,
      });
    } catch (error) {
      if (error.status === 403) return { ...started, routed: true };
      await announce(started);
      throw error;
    }
  }

  if (action === "start") throw new RequestError(409, "This request is already with its approvers");

  const live = await loadLive(entities, request, employee);
  const actor = {
    email: normalize(user.email), user_id: user.id, name: user.full_name || user.email,
    isAdmin: user.role === "admin",
  };
  const changes = action === "override"
    ? override(request, { decision, remarks, actor, live, now })
    : decide(request, { action, remarks, actor, live, now });
  if (changes.workflow_state !== "finalizing") {
    return commit(entities, request, changes);
  }
  const balance = await findBalance(entities, {
    employee, leaveTypeId: request.leave_type_id, days: request.days, required: true,
  });
  const claimed = await commit(entities, request, { ...changes, balance_id: balance?.id ?? "" });
  return claimed && finalize(entities, claimed);
}

export async function handleDecideLeaveRequest(base44, body, { appUrl } = {}) {
  const user = await requireUser(base44);
  const requestId = requireId(body?.request_id, "request_id");
  const { action } = body;
  if (!ACTIONS.includes(action)) {
    throw new RequestError(400, `action must be one of: ${ACTIONS.join(", ")}`);
  }
  const decision = action === "override" ? body.decision : action;
  if (action === "override" && !["approve", "reject"].includes(decision)) {
    throw new RequestError(400, "decision must be approve or reject");
  }
  const remarks = readRemarks(body.remarks, EXPLAIN[action]);
  const { entities } = base44.asServiceRole;
  const announce = (request) => notifyLeaveChange(base44, request, user, appUrl);
  const { routed, ...saved } = await withRequest(entities, requestId, (request) =>
    attempt(entities, user, { request, action, decision, remarks, announce }));
  await announce(saved);
  return { ...summary(saved), ...(routed ? { routed } : {}) };
}
