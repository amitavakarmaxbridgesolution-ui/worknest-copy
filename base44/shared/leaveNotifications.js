// In-app notifications and emails for the leave workflow.
//
// Called after a change has been saved. It works from the saved state rather
// than from the action, and claims each message on the request before sending,
// so retries and simultaneous actions can never send the same message twice.
// Nothing here may fail the leave action itself.
import { nullOn } from "./caller.js";
import { filterAll, findLeaveApprovers, normalize } from "./leaveApprovers.js";
import { describe, toEmail, toInApp } from "./leaveMessages.js";
import { isStarted } from "./leaveWorkflow.js";

const EMAIL_TIMEOUT_MS = 8000;

const spellings = (emails) => [...new Set(emails.flatMap((email) => [email, normalize(email)]))];

async function admins(entities, request) {
  // Nobody approves the same leave twice, but whoever approved it may review its cancellation.
  const done = (request.status === "pending" ? request.approvals ?? [] : []).filter((r) => r.status === "approved").map((r) => normalize(r.approver_email));
  const excluded = [normalize(request.employee_email), ...done];
  return (await filterAll(entities.User, { role: "admin" }))
    .filter((user) => user.is_active !== false && !excluded.includes(normalize(user.email)))
    .map((user) => user.email);
}

/**
 * Who has to act on the request now. `stage` identifies the step they act on.
 * Returns null while an approval or restoration is being completed.
 */
async function awaiting(entities, request) {
  if (["finalizing", "restoring"].includes(request.workflow_state)) return null;
  if (request.status === "cancellation_pending") {
    const employee = request.employee_id
      ? await entities.Employee.get(request.employee_id).catch(nullOn(404)) : null;
    const { levels } = employee ? await findLeaveApprovers(entities, employee) : { levels: [] };
    const hr = levels.find(({ level }) => level === "hr")?.approvers.map((a) => a.email) ?? [];
    return {
      event: "cancellation_review", stage: `cancellation-${request.cancellations.length}`,
      emails: hr.length > 0 ? hr : await admins(entities, request),
    };
  }
  if (request.status !== "pending" || !isStarted(request)) return { stage: "", emails: [] };
  const level = request.current_level;
  const emails = request.approvals
    .filter((row) => row.level === level && row.status === "pending").map((row) => row.approver_email);
  return {
    event: "approval_needed", stage: level,
    emails: emails.length > 0 || level !== "hr" ? emails : await admins(entities, request),
  };
}

/** What just finished, and who should hear about it. */
function outcome(request) {
  const rows = request.approvals ?? [];
  const emailsOf = (test) => rows.filter((r) => r.status !== "skipped" && test(r)).map((r) => r.approver_email);
  const employee = request.employee_email;
  const leads = () => emailsOf((r) => r.level !== "hr");
  // Approvers whose turn had come, whether or not they decided.
  const involved = () => emailsOf((r) => r.assigned_at);
  const overridden = rows.some((r) => r.acting_as === "hr_override" && ["approved", "rejected"].includes(r.status));
  const last = request.cancellations?.at(-1);

  if (last) {
    const everyone = [employee, ...leads(), ...emailsOf((r) => r.level === "hr" && r.status === "approved")];
    if (request.status === "cancelled") return { event: "cancellation_approved", emails: everyone };
    if (request.status === "approved" && last.status === "rejected") {
      return { event: "cancellation_rejected", emails: everyone };
    }
    return null;
  }
  switch (request.status) {
    case "approved": return { event: overridden ? "override_approved" : "approved", emails: [employee, ...leads()] };
    case "rejected": return overridden
      ? { event: "override_rejected", emails: [employee, ...leads()] }
      : { event: "rejected", emails: [employee, ...involved()] };
    case "cancelled": return { event: "cancelled", emails: [employee, ...involved()] };
    default: return null;
  }
}

async function claim(entities, request, key) {
  const { updated } = await entities.LeaveRequest.updateMany(
    { id: request.id, notified: { $nin: [key] } }, { $addToSet: { notified: key } },
  );
  return updated === 1;
}

/** Marks approval notifications resolved once their recipient need not act. */
async function resolveObsolete(entities, requestId, now) {
  const query = {
    leave_request_id: requestId, resolved: false,
    $or: [{ stage: { $ne: now.stage } }, { user_email: { $nin: spellings(now.emails) } }],
  };
  for (let more = true; more;) {
    const result = await entities.Notification.updateMany(query, { $set: { resolved: true, read: true } });
    more = result.has_more && result.updated > 0;
  }
}

async function loadContext(entities, request, emails) {
  const wanted = spellings(emails);
  const [users, preferences, settings, type, employee] = await Promise.all([
    filterAll(entities.User, { email: { $in: wanted } }),
    entities.NotificationPreference.filter({ user_email: { $in: wanted } }, "-updated_date", 500),
    entities.AppSetting.filter({ key: { $in: ["notif_email_enabled", "branding_app_name"] } }, "created_date", 10),
    entities.LeaveType.get(request.leave_type_id).catch(nullOn(404)),
    request.employee_name || !request.employee_id
      ? null : entities.Employee.get(request.employee_id).catch(nullOn(404)),
  ]);
  const setting = (key) => settings.find((s) => s.key === key)?.value;
  const find = (rows, field, email) => rows.find((row) => normalize(row[field]) === normalize(email));
  return {
    // Access rules match emails exactly, so use the login's own spelling.
    address: (email) => find(users, "email", email)?.email ?? normalize(email),
    allows: (email, channel) => find(preferences, "user_email", email)?.[channel] !== false,
    emailsOn: String(setting("notif_email_enabled") || "true") !== "false",
    appName: setting("branding_app_name") || "WorkNest",
    names: {
      employeeName: request.employee_name
        || `${employee?.first_name ?? ""} ${employee?.last_name ?? ""}`.trim() || request.employee_email,
      leaveType: type?.name || "Leave",
    },
  };
}

const withTimeout = (promise) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Sending the email took too long")), EMAIL_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const logFailures = (results) => results.filter((r) => r.status === "rejected")
  .forEach((r) => console.error("Leave notification failed:", r.reason?.message));

async function notify(base44, saved, actor, appUrl) {
  const { entities, integrations } = base44.asServiceRole;
  const latest = await entities.LeaveRequest.get(saved.id);
  const now = await awaiting(entities, latest);
  const finished = outcome(saved);

  const messages = new Map();
  const add = (emails, message) => emails.filter((email) => normalize(email)).forEach((email) => {
    const to = normalize(email);
    if (!messages.has(to)) messages.set(to, { to, ...message });
  });
  if (now?.event) add(now.emails, { event: now.event, stage: now.stage, request: latest });
  if (finished) {
    // Whoever took the action already knows.
    add(finished.emails.filter((email) => normalize(email) !== normalize(actor.email)), {
      event: finished.event, request: saved,
    });
  }

  const context = await loadContext(entities, saved, [...messages.keys()]);
  const link = `/leave-requests?request=${encodeURIComponent(saved.id)}`;
  const round = saved.cancellations?.length ?? 0;
  const prepared = await Promise.allSettled([...messages.values()].map(async (message) => {
    const key = `${message.event}:${message.stage ?? round}:${message.to}`;
    if (!(await claim(entities, saved, key))) return null;
    const content = describe(message.event, message.request, context.names);
    const address = context.address(message.to);
    if (context.allows(message.to, "in_app_enabled")) {
      await entities.Notification.create({
        user_email: address, ...toInApp(content), type: "leave", read: false, link, leave_request_id: saved.id,
        ...(message.stage ? { stage: message.stage, resolved: false } : {}),
      }).catch((error) => logFailures([{ status: "rejected", reason: error }]));
    }
    return { ...message, address, content };
  }));
  logFailures(prepared);

  // The request may have moved on while these were being created. Looking again
  // afterwards guarantees that no outdated approval notification is left open.
  const current = await awaiting(entities, await entities.LeaveRequest.get(saved.id));
  if (current) await resolveObsolete(entities, saved.id, current);

  if (!context.emailsOn) return;
  const stillNeeded = (message) => !message.stage || !current
    || (message.stage === current.stage && current.emails.some((email) => normalize(email) === message.to));
  const url = appUrl ? `${appUrl.replace(/\/+$/, "")}${link}` : "";
  logFailures(await Promise.allSettled(prepared
    .map((result) => result.value)
    .filter((message) => message && stillNeeded(message) && context.allows(message.to, "email_enabled"))
    .map((message) => withTimeout(integrations.Core.SendEmail({
      to: message.address, ...toEmail(message.content, { appName: context.appName, url }),
    })))));
}

/** Sends whatever the saved change calls for. Never throws. */
export async function notifyLeaveChange(base44, saved, actor, appUrl) {
  try {
    await notify(base44, saved, actor, appUrl);
  } catch (error) {
    console.error("Leave notifications failed:", error?.message);
  }
}
