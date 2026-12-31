// Turns a leave request's approval records into what the page shows.
const LEVELS = ["team_lead", "manager", "hr"];
const LEVEL_LABELS = { team_lead: "Team Leader", manager: "Project Manager", hr: "HR" };
const ACTING_AS = { hr_override: "HR override", admin_fallback: "Admin acting for HR" };

const APPROVAL_STATUS = {
  waiting: "Not yet reached", pending: "Awaiting decision", approved: "Approved", rejected: "Rejected",
  not_required: "Not required", skipped: "Skipped", overridden: "Overridden", cancelled: "Cancelled",
};

const date = (value, options) => new Date(`${value}T00:00:00Z`)
  .toLocaleDateString("en-GB", { timeZone: "UTC", ...options });

export function formatDates(from, to) {
  if (!from || !to) return "—";
  const full = { day: "numeric", month: "short", year: "numeric" };
  if (from === to) return date(from, full);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8, 10))}–${date(to, full)}`;
  const start = from.slice(0, 4) === to.slice(0, 4) ? { day: "numeric", month: "short" } : full;
  return `${date(from, start)} – ${date(to, full)}`;
}

export const statusLabel = (status) => {
  const text = (status || "").replace(/_/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const rowsAt = (request, level) => (request.approvals || []).filter((row) => row.level === level);

/** The status with its approval progress, as shown in lists. */
export function statusSummary(request) {
  if (request.status === "cancellation_pending") return { label: statusLabel(request.status), detail: "Awaiting HR" };
  if (request.status !== "pending") return { label: statusLabel(request.status), detail: "" };
  if (!request.current_level) return { label: "Pending", detail: "Not yet with approvers" };
  if (request.current_level !== "manager") return { label: `Pending ${LEVEL_LABELS[request.current_level]}`, detail: "" };
  const rows = rowsAt(request, "manager").filter((row) => row.status !== "skipped");
  if (rows.length < 2) return { label: "Pending Manager", detail: "" };
  const approved = rows.filter((row) => row.status === "approved").length;
  return { label: "Pending Managers", detail: `${approved} of ${rows.length} approved` };
}

export function statusText(request) {
  const { label, detail } = statusSummary(request);
  return detail ? `${label} (${detail})` : label;
}

const days = (count) => `${count} day${count === 1 ? "" : "s"}`;

const stageStatus = (rows) => ["rejected", "pending", "waiting", "approved", "overridden", "cancelled", "skipped"]
  .find((status) => rows.some((row) => row.status === status)) ?? "not_required";

function approvalStage(level, rows) {
  // At HR any one approval is enough, so it settles the stage.
  const settled = level === "hr" && rows.find((row) => row.status === "approved");
  return {
    key: level,
    title: level === "manager" && rows.length > 1 ? "Project Managers" : LEVEL_LABELS[level],
    status: settled ? "approved" : stageStatus(rows),
    note: level === "hr" && rows.filter((row) => row.status === "pending").length > 1
      ? "Any one HR Manager can decide" : "",
    progress: level === "manager" && rows.length > 1
      ? `${rows.filter((row) => row.status === "approved").length} of ${rows.length} approved` : "",
    people: rows.map((row) => ({
      key: `${level}-${row.approver_id}`,
      name: row.approver_name || row.approver_email,
      email: row.approver_email,
      status: row.status,
      label: APPROVAL_STATUS[row.status] || statusLabel(row.status),
      tag: ACTING_AS[row.acting_as] || "",
      at: row.decided_at,
      remarks: row.remarks,
    })),
  };
}

function cancellationEvents(request) {
  return (request.cancellations || []).flatMap((entry, i) => {
    const direct = entry.type === "hr_direct";
    const done = entry.status === "approved" && request.status === "cancelled";
    const events = direct ? [] : [{
      key: `cancel-${i}`, title: "Cancellation requested", status: entry.status === "pending" ? "pending" : "done",
      by: entry.requested_by, at: entry.requested_at, remarks: entry.reason,
      note: entry.status === "pending" ? "Awaiting HR. The leave stays approved until HR agrees." : "",
    }];
    if (entry.status === "pending") return events;
    let title = "Cancellation rejected";
    if (entry.status === "approved") title = done ? "Leave cancelled" : "Cancellation being completed";
    return [...events, {
      key: `cancel-${i}-decision`, title,
      status: entry.status === "rejected" ? "rejected" : done ? "cancelled" : "pending",
      by: entry.decided_by_name || entry.decided_by, at: entry.decided_at, remarks: entry.remarks,
      tag: ACTING_AS[entry.acting_as] || (direct ? "Cancelled by HR" : ""),
      note: done ? `${days(entry.restore_days ?? 0)} returned to the balance`
        : entry.status === "rejected" ? "The leave stays approved" : "",
    }];
  });
}

/** Every step of the request, oldest first. */
export function buildTimeline(request) {
  const events = [{
    key: "submitted", title: "Submitted", status: "done",
    by: request.submitted_by || request.employee_email, at: request.created_date,
  }];
  for (const level of LEVELS) {
    const rows = rowsAt(request, level);
    if (rows.length > 0) events.push(approvalStage(level, rows));
  }
  if (!request.current_level) {
    events.push({
      key: "legacy", title: "No approval records", status: "waiting",
      note: request.status === "pending"
        ? "Created before the approval workflow. It joins the workflow when an approver acts on it."
        : "This request was completed before the approval workflow.",
    });
  } else if (request.status === "pending" && !rowsAt(request, "hr").some((r) => r.status !== "skipped")) {
    events.push({
      key: "hr-missing", title: "HR", status: request.current_level === "hr" ? "pending" : "waiting",
      note: "No HR Manager is available, so an admin can decide.",
    });
  }
  const cancellations = cancellationEvents(request);
  if (request.status === "cancelled" && cancellations.length === 0) {
    events.push({
      key: "cancelled", title: "Request cancelled", status: "cancelled",
      by: request.cancelled_by, at: request.completed_at, remarks: request.cancellation_reason,
    });
  } else if (request.days_deducted !== undefined && request.days_deducted !== null) {
    events.push({
      key: "approved", title: "Leave approved", status: "approved", at: request.completed_at,
      note: request.days_deducted > 0 ? `${days(request.days_deducted)} added to used leave` : "No balance deducted",
    });
  }
  return [...events, ...cancellations];
}
