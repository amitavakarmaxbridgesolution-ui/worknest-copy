import { requireUser, RequestError } from "../../shared/caller.js";
import { findRequestsWithoutHr, normalize } from "../../shared/leaveApprovers.js";

function pendingFor(row, email, fallback) {
  const mine = (row.approvals || []).filter(a => normalize(a.approver_email) === email);
  const hr = mine.some(a => a.level === "hr" && a.status !== "skipped");
  if (row.status === "cancellation_pending") {
    return fallback || hr || (!mine.length && row.approver_emails?.some(e => normalize(e) === email));
  }
  if (row.status !== "pending") return false;
  if (row.workflow_state === "finalizing") return fallback || hr;
  return (fallback && row.current_level === "hr")
    || mine.some(a => a.level === row.current_level && a.status === "pending");
}

// Scan caller-visible rows in bounded batches. The pending count spans the
// whole team tab, independent of the current search, status and page.
export async function handleListLeaveRequests(client, body) {
  const user = await requireUser(client);
  const email = normalize(user.email);
  if (!email) throw new RequestError(403, "An email is required");
  const { tab, page = 1, size = 10, search = "", status = "", pending = false } = body ?? {};
  if (!["mine", "team"].includes(tab) || !Number.isSafeInteger(page) || page < 1
      || !Number.isInteger(size) || size < 1 || size > 100 || typeof search !== "string"
      || typeof status !== "string" || typeof pending !== "boolean") {
    throw new RequestError(400, "Invalid leave list options");
  }
  const admin = user.role === "admin";
  const team = tab === "team";
  const query = !team ? { employee_email: user.email } : admin ? {} : { approver_emails: user.email };
  const assigned = row => normalize(row.employee_email) !== email
    && Array.isArray(row.approver_emails) && row.approver_emails.some(e => normalize(e) === email);
  const term = search.toLowerCase();
  const items = [];
  let total = 0;
  let count = 0;
  for (let skip = 0; ; skip += 500) {
    const rows = await client.entities.LeaveRequest.filter(query, "-updated_date", 500, skip);
    const candidates = team && admin ? rows.filter(r => r.status === "cancellation_pending"
      || (r.status === "pending" && r.current_level === "hr")) : [];
    const fallback = candidates.length
      ? new Set((await findRequestsWithoutHr(client.asServiceRole.entities, candidates)).map(r => r.id))
      : new Set();
    for (const row of rows) {
      if ((normalize(row.employee_email) === email) === team) continue;
      if (team && !admin && !assigned(row)) continue;
      const waiting = team && pendingFor(row, email, fallback.has(row.id));
      if (waiting) count++;
      if ((team && pending && !waiting) || (status && row.status !== status)) continue;
      if (term && ![row.employee_name, row.employee_email, row.reason]
        .some(value => String(value ?? "").toLowerCase().includes(term))) continue;
      if (total >= (page - 1) * size && items.length < size) items.push(row);
      total++;
    }
    if (rows.length < 500) break;
  }
  return { items, total, count };
}
