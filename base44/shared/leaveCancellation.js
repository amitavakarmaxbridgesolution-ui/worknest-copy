// Pure state transitions for cancelling approved leave. The approvals made for
// the leave itself are never touched; each attempt to cancel is appended to
// `cancellations`. Leave stays approved until its days have been restored.
import { normalize } from "./leaveApprovers.js";

const replaceLast = (request, changes) => {
  const entries = request.cancellations;
  return [...entries.slice(0, -1), { ...entries.at(-1), ...changes }];
};

export const requestCancellation = (request, { by, reason, hr, now }) => ({
  status: "cancellation_pending",
  cancellations: [...(request.cancellations ?? []), {
    type: "employee_request", status: "pending", reason, requested_by: by, requested_at: now,
  }],
  // HR may have changed since approval; whoever decides must be able to read it.
  approver_emails: [...new Set([
    ...(request.approver_emails ?? []), ...hr.flatMap((a) => [a.email, normalize(a.email)]),
  ])],
});

const decision = (status, { actor, remarks, now }) => ({
  status, remarks, decided_at: now, decided_by: actor.email, decided_by_id: actor.employee_id,
  decided_by_name: actor.name, acting_as: actor.acting_as,
});

export const rejectCancellation = (request, details) => ({
  status: "approved",
  cancellations: replaceLast(request, decision("rejected", details)),
});

/** Claims the request for cancellation; the days are restored in the next step. */
export function claimCancellation(request, { restoreDays, ...details }) {
  const decided = { ...decision("approved", details), restore_days: restoreDays };
  return {
    workflow_state: "restoring",
    cancellations: request.status === "cancellation_pending"
      ? replaceLast(request, decided)
      : [...(request.cancellations ?? []), {
        type: "hr_direct", reason: details.remarks, requested_by: details.actor.email,
        requested_at: details.now, ...decided,
      }],
  };
}

export function finishCancellation(request, now) {
  const entry = request.cancellations.at(-1);
  return {
    status: "cancelled", workflow_state: "completed", cancelled_at: now,
    cancelled_by: entry.requested_by, cancellation_reason: entry.reason,
    days_restored: entry.restore_days,
  };
}

/** Undoes a claim whose days could not be restored. */
export function undoClaim(request) {
  const { type, reason, requested_by, requested_at } = request.cancellations.at(-1);
  return {
    workflow_state: "completed",
    cancellations: type === "hr_direct"
      ? request.cancellations.slice(0, -1)
      : [...request.cancellations.slice(0, -1), {
        type, status: "pending", reason, requested_by, requested_at,
      }],
  };
}
