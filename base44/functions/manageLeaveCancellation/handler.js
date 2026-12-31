import { RequestError, nullOn, requireUser } from "../../shared/caller.js";
import { findLeaveApprovers, normalize } from "../../shared/leaveApprovers.js";
import { restoreOnce } from "../../shared/leaveBalance.js";
import { notifyLeaveChange } from "../../shared/leaveNotifications.js";
import {
  claimCancellation, finishCancellation, rejectCancellation, requestCancellation, undoClaim,
} from "../../shared/leaveCancellation.js";
import {
  commit, isRequester, loadRequester, readRemarks, statusText, summary, withRequest,
} from "../../shared/leaveRequests.js";

// request: the employee asks to cancel approved, upcoming leave
// approve / reject: HR decides that request
// cancel: HR cancels approved leave directly
const EXPECTED_STATUS = {
  request: "approved", cancel: "approved",
  approve: "cancellation_pending", reject: "cancellation_pending",
};
const DEFAULT_TIMEZONE = "Asia/Kolkata";

async function hasStarted(entities, request, employee) {
  const branch = employee?.branch_id
    ? await entities.Branch.get(employee.branch_id).catch(nullOn(404)) : null;
  const [setting] = await entities.AppSetting.filter({ key: "hr_default_timezone" }, "created_date", 1);
  for (const timeZone of [branch?.timezone, setting?.value, DEFAULT_TIMEZONE].filter(Boolean)) {
    try {
      return request.from_date <= new Date().toLocaleDateString("en-CA", { timeZone });
    } catch { /* not a valid time zone name: use the next one */ }
  }
  return true;
}

async function currentHr(entities, employee) {
  const { levels } = await findLeaveApprovers(entities, employee);
  return levels.find(({ level }) => level === "hr")?.approvers ?? [];
}

async function requireHr(entities, user, employee) {
  const hr = await currentHr(entities, employee);
  const mine = hr.find((approver) => normalize(approver.email) === normalize(user.email));
  if (mine) return { ...mine, acting_as: "approver" };
  if (hr.length === 0 && user.role === "admin") {
    return {
      employee_id: user.id, name: user.full_name || user.email, email: user.email,
      acting_as: "admin_fallback",
    };
  }
  throw new RequestError(403, "Only an eligible HR Manager can do this");
}

// Leave that has begun may be partly taken, so HR states what to give back.
function daysToRestore(request, started, requested) {
  const deducted = request.balance_id ? request.days_deducted ?? 0 : 0;
  if (deducted === 0 || !started) return deducted;
  const valid = requested !== undefined && requested !== null && requested !== "";
  const days = Number(requested);
  if (!valid || !Number.isFinite(days) || days < 0 || days > deducted) {
    throw new RequestError(400, `This leave has already started: enter how many of its ${deducted} day(s) to restore`);
  }
  return days;
}

/** Completes an approved cancellation. Safe to repeat after a crash. */
async function finish(entities, request) {
  const days = request.cancellations.at(-1).restore_days;
  if (days > 0) {
    const failure = await restoreOnce(entities, {
      balanceId: request.balance_id, requestId: request.id, attempt: request.workflow_version, days,
    });
    if (failure) {
      await commit(entities, request, undoClaim(request));
      throw failure;
    }
  }
  const saved = await commit(entities, request, finishCancellation(request, new Date().toISOString()));
  if (saved) return saved;
  const latest = await entities.LeaveRequest.get(request.id);
  if (latest.status === "cancelled") return latest;
  throw new RequestError(409, "This request changed while it was being cancelled, please try again");
}

async function attempt(entities, user, { request, action, remarks, restoreDays }) {
  if (request.workflow_state === "restoring") {
    if (action === "approve" || action === "cancel") {
      const employee = await loadRequester(entities, request, user);
      await requireHr(entities, user, employee);
      return finish(entities, request);
    }
    throw new RequestError(409, "This leave is already being cancelled");
  }
  if (request.status !== EXPECTED_STATUS[action]) {
    throw new RequestError(409, `This is not possible while the request is ${statusText(request.status)}`);
  }

  const now = new Date().toISOString();
  if (action === "request") {
    if (!(await isRequester(entities, request, user))) {
      throw new RequestError(403, "You can only request cancellation of your own leave");
    }
    const [employee] = await entities.Employee.filter({ work_email: user.email }, "created_date", 1);
    if (await hasStarted(entities, request, employee)) {
      throw new RequestError(409, "This leave has already started or passed; please ask HR to review it");
    }
    const hr = employee ? await currentHr(entities, employee) : [];
    return commit(entities, request, requestCancellation(request, {
      by: user.email, reason: remarks, hr, now,
    }));
  }

  const employee = await loadRequester(entities, request, user);
  const actor = await requireHr(entities, user, employee);
  if (action === "reject") {
    return commit(entities, request, rejectCancellation(request, { actor, remarks, now }));
  }
  const started = await hasStarted(entities, request, employee);
  const claimed = await commit(entities, request, claimCancellation(request, {
    actor, remarks, now, restoreDays: daysToRestore(request, started, restoreDays),
  }));
  return claimed && finish(entities, claimed);
}

export async function handleManageLeaveCancellation(base44, body, { appUrl } = {}) {
  const user = await requireUser(base44);
  const action = body?.action;
  if (!Object.hasOwn(EXPECTED_STATUS, action ?? "")) {
    throw new RequestError(400, `action must be one of: ${Object.keys(EXPECTED_STATUS).join(", ")}`);
  }
  const remarks = readRemarks(body.remarks, action === "approve" ? null : "Remarks");
  const { entities } = base44.asServiceRole;
  const saved = await withRequest(entities, body.request_id, (request) =>
    attempt(entities, user, { request, action, remarks, restoreDays: body.restore_days }));
  await notifyLeaveChange(base44, saved, user, appUrl);
  return summary(saved);
}
