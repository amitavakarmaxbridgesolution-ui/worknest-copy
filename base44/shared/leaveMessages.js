// Wording of leave notifications and emails.
const LEVEL_NAMES = { team_lead: "Team Leader", manager: "Project Managers", hr: "HR" };

const TITLES = {
  approval_needed: "Leave approval needed",
  cancellation_review: "Leave cancellation approval needed",
  approved: "Leave approved",
  rejected: "Leave rejected",
  override_approved: "Leave approved by HR override",
  override_rejected: "Leave rejected by HR override",
  cancelled: "Leave request cancelled",
  cancellation_approved: "Leave cancelled",
  cancellation_rejected: "Leave cancellation rejected",
};

const date = (value, options) => new Date(`${value}T00:00:00Z`)
  .toLocaleDateString("en-GB", { timeZone: "UTC", ...options });

export function formatDates(from, to) {
  const full = { day: "numeric", month: "short", year: "numeric" };
  if (from === to) return date(from, full);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8, 10))}–${date(to, full)}`;
  const start = from.slice(0, 4) === to.slice(0, 4) ? { day: "numeric", month: "short" } : full;
  return `${date(from, start)} – ${date(to, full)}`;
}

function statusText(request) {
  if (request.status !== "pending") {
    const text = request.status.replace(/_/g, " ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  const rows = request.approvals.filter((r) => r.level === request.current_level && r.status !== "skipped");
  const progress = request.current_level === "manager" && rows.length > 1
    ? ` (${rows.filter((r) => r.status === "approved").length} of ${rows.length} approved)` : "";
  return `Pending ${LEVEL_NAMES[request.current_level]}${progress}`;
}

// The remarks that explain the event, if any were given.
function explanation(event, request) {
  const last = request.cancellations?.at(-1);
  switch (event) {
    case "rejected":
    case "override_approved":
    case "override_rejected":
      return ["Remarks", request.approvals.find((r) => r.approver_id === request.approver_id
        && ["approved", "rejected"].includes(r.status))?.remarks];
    case "cancelled": return ["Cancellation reason", request.cancellation_reason];
    case "cancellation_review": return ["Cancellation reason", last?.reason];
    case "cancellation_approved":
    case "cancellation_rejected": return ["Remarks", last?.remarks];
    default: return ["", ""];
  }
}

export function describe(event, request, { employeeName, leaveType }) {
  const [label, text] = explanation(event, request);
  return {
    title: TITLES[event],
    details: [
      ["Employee", employeeName],
      ["Leave type", leaveType],
      ["Dates", formatDates(request.from_date, request.to_date)],
      ["Total days", String(request.days)],
      ["Status", statusText(request)],
      ...(text ? [[label, text]] : []),
    ],
  };
}

export function toInApp({ title, details }) {
  const [[, employee], [, type], [, dates], [, days], ...rest] = details;
  return {
    title,
    body: [
      `${employee} · ${type}`,
      `${dates} · ${days} day${days === "1" ? "" : "s"}`,
      ...rest.map(([label, value]) => `${label}: ${value}`),
    ].join("\n"),
  };
}

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** `url` is empty when the app's address is not configured. */
export function toEmail({ title, details }, { appName, url }) {
  const rows = details.map(([label, value]) => `<tr>
<td style="padding:6px 16px 6px 0;color:#64748b;vertical-align:top;white-space:nowrap">${escapeHtml(label)}</td>
<td style="padding:6px 0;white-space:pre-wrap">${escapeHtml(value)}</td></tr>`).join("");
  const button = url
    ? `<p style="margin:24px 0 0"><a href="${escapeHtml(url)}" style="background:#111827;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none">View Request</a></p>`
    : `<p style="margin:24px 0 0">Sign in and open Notifications to view this request.</p>`;
  return {
    subject: `${title}: ${details[0][1]}`.replace(/\s+/g, " "),
    body: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111827;max-width:560px">
<p style="color:#64748b;margin:0 0 8px">${escapeHtml(appName)}</p>
<h2 style="font-size:18px;margin:0 0 12px">${escapeHtml(title)}</h2>
<table style="border-collapse:collapse;font-size:14px">${rows}</table>${button}</div>`,
    text: [title, "", ...details.map(([label, value]) => `${label}: ${value}`), "",
      url ? `View Request: ${url}` : "Sign in and open Notifications to view this request."].join("\n"),
  };
}
