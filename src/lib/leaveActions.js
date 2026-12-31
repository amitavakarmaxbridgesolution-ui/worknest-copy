// Which leave actions to offer. The server enforces the same rules; this only
// decides what is shown.
import { invokeFunction } from "@/lib/invokeFunction";

const DECIDE = "decideLeaveRequest";
const CANCEL_APPROVED = "manageLeaveCancellation";

const today = () => new Date().toLocaleDateString("en-CA");
export const sameEmail = (a, b) => !!a && a.toLowerCase() === b?.toLowerCase();

export const isOwn = (row, user) => sameEmail(row.employee_email, user?.email);
const isAdmin = (user) => user?.role === "admin";
const myRows = (row, user) => (row.approvals || []).filter((a) => sameEmail(a.approver_email, user?.email));
const isListed = (row, user) => Array.isArray(row.approver_emails)
  && row.approver_emails.some((email) => sameEmail(email, user?.email));
export const canViewTeamRequest = (row, user) => !isOwn(row, user) && (isAdmin(user) || isListed(row, user));
const isHr = (row, user) => myRows(row, user).some((a) => a.level === "hr" && a.status !== "skipped");

// `forHr` is true when this user is an admin and no HR Manager can decide the
// request, which only the server can tell (see fetchNeedsAdmin).

// Only when it is this person's turn.
const canDecide = (row, user, forHr) => {
  if (isOwn(row, user)) return false;
  if (row.workflow_state === "finalizing") return forHr || isHr(row, user);
  if (forHr && row.current_level === "hr") return true;
  return myRows(row, user).some((a) => a.level === row.current_level && a.status === "pending");
};
const canOverride = (row, user) => !isOwn(row, user)
  && row.workflow_state !== "finalizing" && ["team_lead", "manager"].includes(row.current_level) && isHr(row, user);
// Requests that predate the workflow have no approvers yet.
const canStart = (row, user) => !isOwn(row, user) && isAdmin(user) && !row.current_level;
const canCancelPending = (row, user) => isAdmin(user) || isOwn(row, user);
const canCancelApproved = (row, user, forHr) => !isOwn(row, user) && (forHr || isHr(row, user));
// HR staff who joined after the approval were given access without an approval row.
const canDecideCancellation = (row, user, forHr) => canCancelApproved(row, user, forHr)
  || (!isOwn(row, user) && myRows(row, user).length === 0 && isListed(row, user));
const canRequestCancellation = (row, user) => isOwn(row, user) && row.from_date > today();

const remarks = { remarksLabel: "Remarks", remarksRequired: true };
const reason = { remarksLabel: "Reason", remarksRequired: true };
const danger = { variant: "destructive" };

const ACTIONS = [
  {
    match: "pending", key: "start", label: "Send to Approvers", action: "start", group: "start", when: canStart,
    title: "Send to approvers?", description: "The request goes through the normal approval steps, starting with the first approver.",
  },
  {
    match: "pending", key: "reject", label: "Reject", action: "reject", group: "decide", ...danger, ...remarks, when: canDecide,
    title: "Reject leave request?", description: "This ends the approval process for this request.",
  },
  {
    match: "pending", key: "approve", label: "Approve", action: "approve", group: "decide", remarksLabel: "Remarks", when: canDecide,
    title: "Approve leave request?", description: "Your approval is recorded and the request moves to the next step.",
  },
  {
    match: "pending", key: "override-reject", label: "Override: Reject", action: "override", decision: "reject", group: "override", ...danger, ...remarks, when: canOverride,
    title: "Reject by HR override?", description: "Approvers who have not decided yet are marked as overridden, and the leave is rejected.",
  },
  {
    match: "pending", key: "override-approve", label: "Override: Approve", action: "override", decision: "approve", group: "override", ...remarks, when: canOverride,
    title: "Approve by HR override?", description: "Approvers who have not decided yet are marked as overridden, and the leave is approved.",
  },
  {
    match: "pending", key: "cancel", label: "Cancel Request", action: "cancel", group: "cancel", ...danger, ...reason, when: canCancelPending,
    title: "Cancel this leave request?", description: "This cannot be undone.",
  },
  {
    match: "approved", key: "request-cancellation", label: "Request Cancellation", fn: CANCEL_APPROVED, action: "request", group: "cancel", ...danger, ...reason, when: canRequestCancellation,
    title: "Request cancellation?", description: "HR decides on this request. The leave stays approved until then.",
  },
  {
    match: "approved", key: "hr-cancel", label: "Cancel Leave", fn: CANCEL_APPROVED, action: "cancel", group: "cancel", asksDays: true, ...danger, ...remarks, when: canCancelApproved,
    title: "Cancel this approved leave?", description: "The leave is cancelled and its days are returned to the balance. This cannot be undone.",
  },
  {
    match: "cancellation_pending", key: "reject-cancellation", label: "Reject Cancellation", fn: CANCEL_APPROVED, action: "reject", group: "cancellation", ...danger, ...remarks, when: canDecideCancellation,
    title: "Reject cancellation?", description: "The leave stays approved.",
  },
  {
    match: "cancellation_pending", key: "approve-cancellation", label: "Approve Cancellation", fn: CANCEL_APPROVED, action: "approve", group: "cancellation", asksDays: true, remarksLabel: "Remarks", when: canDecideCancellation,
    title: "Approve cancellation?", description: "The leave is cancelled and its days are returned to the balance. This cannot be undone.",
  },
];

function decideHint(row) {
  if (row.current_level === "hr") return "Your decision is final.";
  if (!row.current_level) return "";
  const waiting = (level) => (row.approvals || []).filter((a) => a.level === level && ["pending", "waiting"].includes(a.status));
  if (waiting(row.current_level).length > 1) return "The other managers must approve too.";
  const next = row.current_level === "team_lead" && waiting("manager").length > 0 ? "the Project Managers" : "HR";
  return `If you approve, this request goes to ${next}.`;
}

const HEADINGS = {
  start: () => ["Not yet with its approvers", "This request was created before the approval workflow."],
  decide: (row) => ["Your approval is required", decideHint(row)],
  override: () => ["HR override", "Decide now, without waiting for the remaining approvers."],
  cancel: () => ["", ""],
  cancellation: () => ["Cancellation requested", "The leave stays approved until you decide."],
};

/** The actions this user may take now, grouped for display. */
export function actionGroups(row, user, forHr = false) {
  const allowed = ACTIONS.filter((a) => a.match === row.status && a.when(row, user, forHr));
  return Object.entries(HEADINGS)
    .map(([group, heading]) => {
      const [title, hint] = heading(row);
      return { group, title, hint, actions: allowed.filter((a) => a.group === group) };
    })
    .filter(({ actions }) => actions.length > 0);
}

/** Ids of the given requests that an admin may decide because no HR Manager can. */
export async function fetchNeedsAdmin(rows, user) {
  const ids = rows.filter((row) => !isOwn(row, user)).map((row) => row.id);
  if (!isAdmin(user) || ids.length === 0) return new Set();
  try {
    return new Set((await invokeFunction("getLeaveApprovers", { request_ids: ids })).needs_admin);
  } catch {
    return new Set(); // offer nothing rather than something that would be refused
  }
}

/** How many days HR may restore, when HR has to say; otherwise 0. */
export const daysToAsk = (row, action) =>
  (action.asksDays && row.from_date <= today() ? row.days_deducted || 0 : 0);

export function actionCall(row, { fn = DECIDE, action, decision }, input) {
  const payload = { request_id: row.id, action, remarks: input.remarks };
  if (decision) payload.decision = decision;
  if (input.restoreDays !== "") payload.restore_days = input.restoreDays;
  return [fn, payload];
}

export function outcomeText({ fn, action }, result) {
  if (result.routed) return "Leave Request sent to its approvers";
  if (fn === CANCEL_APPROVED && action === "request") return "Cancellation request sent to HR";
  if (fn === CANCEL_APPROVED && action === "reject") return "Cancellation rejected, the leave stays approved";
  if (action === "approve" && result.status === "pending") return "Approval recorded, awaiting the next approver";
  return `Leave Request ${result.status}`;
}
