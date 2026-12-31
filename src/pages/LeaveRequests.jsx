import React, { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { base44 } from "@/api/base44Client";
import { invokeFunction } from "@/lib/invokeFunction";
import { actionGroups, canViewTeamRequest, isOwn } from "@/lib/leaveActions";
import { statusLabel, statusText } from "@/lib/leaveTimeline";
import CrudPage from "@/components/CrudPage";
import LeaveDetailsDrawer from "@/components/leave/LeaveDetailsDrawer";
import LeaveStatus from "@/components/leave/LeaveStatus";

const employee = (r) => r.employee_name || r.employee_email;

const columns = [
  { key: "employee_email", label: "Employee", render: employee },
  { key: "leave_type_id", label: "Leave Type", render: (r, lk) => lk.LeaveType?.[r.leave_type_id] || "—" },
  { key: "from_date", label: "From" },
  { key: "to_date", label: "To" },
  { key: "days", label: "Days" },
  { key: "reason", label: "Reason" },
  { key: "status", label: "Status", value: statusText, render: (r) => <LeaveStatus request={r} /> },
];

const reasonField = { name: "reason", label: "Reason", type: "textarea" };
const requestFields = [
  { name: "leave_type_id", label: "Leave Type", type: "select", optionsEntity: "LeaveType", optionsLabel: "name", required: true },
  { name: "from_date", label: "From Date", type: "date", required: true },
  { name: "to_date", label: "To Date", type: "date", required: true },
  { name: "days", label: "Days", type: "number" },
  reasonField,
];
// Only admins may request leave for someone else.
const adminFields = [
  { name: "employee_email", label: "Employee Email", type: "email", required: true }, ...requestFields,
];
// The rest of a submitted request can only change through the workflow.
const editFields = [reasonField];

const STATUSES = ["pending", "approved", "rejected", "cancellation_pending", "cancelled"];
const filters = [{ key: "status", label: "All Status", options: STATUSES.map((v) => ({ value: v, label: statusLabel(v) })) }];

// Leave changes go through server functions, which enforce the approval chain.
const loadPage = (options) => invokeFunction("listLeaveRequests", options);
const submitRequest = (values) => invokeFunction("submitLeaveRequest", values);

// The default Docker proxy can read entities but Base44 rejects function
// invocations on its platform domain. Never fall back on an authorization error.
const workflowReadOnly = /^https:\/\/app\.base44\.com\/?$/i.test(import.meta.env.VITE_BASE44_APP_BASE_URL || "");

async function readEntityPage(user, { tab, search, status, pending, page, size }) {
  if (!user?.email) throw new Error("Sign in to view leave requests.");
  const team = tab === "team";
  const requests = base44.entities.LeaveRequest;
  const term = search.toLowerCase();
  const items = [];
  let total = 0;
  let count = 0;
  for (let skip = 0; ; skip += 500) {
    // The older hosted schema rejects filters on approver_emails. Keep the
    // signed-in user's row permissions and check assignments on each page.
    const rows = team
      ? await requests.list("-updated_date", 500, skip)
      : await requests.filter({ employee_email: user.email }, "-updated_date", 500, skip);
    for (const row of rows) {
      if (!(team ? canViewTeamRequest(row, user) : isOwn(row, user))) continue;
      const waiting = team && actionGroups(row, user).some(g => ["decide", "cancellation"].includes(g.group));
      if (waiting) count++;
      if ((team && pending && !waiting) || (status && status !== row.status)) continue;
      if (term && ![row.employee_name, row.employee_email, row.reason]
        .some(value => String(value ?? "").toLowerCase().includes(term))) continue;
      if (total >= (page - 1) * size && items.length < size) items.push(row);
      total++;
    }
    if (rows.length < 500) return { items, total, count };
  }
}

// A User can also be an approver. Check only assignment metadata visible
// to the signed-in account, independently of the personal list and its filters.
async function hasAssignments(user) {
  const fields = ["employee_email", "approver_emails"];
  for (let skip = 0; ; skip += 500) {
    const rows = workflowReadOnly
      ? await base44.entities.LeaveRequest.list("-updated_date", 500, skip, fields)
      : await base44.entities.LeaveRequest.filter({ approver_emails: user.email }, "-updated_date", 500, skip, fields);
    if (rows.some(row => canViewTeamRequest(row, user))) return true;
    if (rows.length < 500) return false;
  }
}

export default function LeaveRequests() {
  const { user } = useAuth();
  return <UserLeaveRequests key={JSON.stringify([user?.email, user?.role])} user={user} />;
}

function UserLeaveRequests({ user }) {
  const entityPage = useCallback(options => readEntityPage(user, options), [user]);
  // The open request lives in the address, so notifications can link to it.
  const [params, setParams] = useSearchParams();
  const requestId = params.get("request");
  const [refreshKey, setRefreshKey] = useState(0);
  const [tab, setTab] = useState(user?.role === "admin" ? "team" : "mine");
  const [assigned, setAssigned] = useState(false);
  const canViewTeam = user?.role === "admin" || assigned;

  useEffect(() => {
    if (!user?.email || user.role === "admin") return;
    let current = true;
    hasAssignments(user).then(found => {
      if (current) setAssigned(found);
    }).catch(() => { if (current) setAssigned(false); });
    return () => { current = false; };
  }, [user, refreshKey]);

  // A link opens the request over the tab it belongs to.
  const showTabOf = useCallback((row) => {
    const team = canViewTeamRequest(row, user);
    if (team) setAssigned(true);
    setTab(team ? "team" : "mine");
  }, [user]);

  const tabs = [
    { value: "mine", label: "My Leave" },
    { value: "team", label: "Team Requests" },
  ];
  const quickFilter = {
    tab: "team", label: workflowReadOnly ? "Assigned to me" : "Pending My Approval",
  };

  return (
    <>
      {workflowReadOnly && (
        <p role="status" className="mb-4 rounded-md border bg-muted px-4 py-3 text-sm">
          Leave requests are read-only until the approval service is connected.
        </p>
      )}
      <CrudPage entityName="LeaveRequest" title="Leave Request" description="Leave applications and approvals"
        readOnly={workflowReadOnly}
        columns={columns} formFields={user?.role === "admin" ? adminFields : requestFields} editFields={editFields}
        canModify={user?.role === "admin"} searchKeys={["employee_name", "employee_email", "reason"]}
        onCreate={submitRequest} onView={(row) => setParams({ request: row.id })} refreshKey={refreshKey} filters={filters}
        tabs={canViewTeam ? tabs : undefined} tab={canViewTeam ? tab : "mine"} onTabChange={setTab}
        quickFilter={canViewTeam ? quickFilter : undefined} loadPage={workflowReadOnly ? entityPage : loadPage}
        defaultValues={{ employee_email: user?.email, status: "pending" }}
      />
      {requestId && (
        <LeaveDetailsDrawer requestId={requestId} readOnly={workflowReadOnly} onLoaded={showTabOf} onChanged={() => setRefreshKey((k) => k + 1)}
          onClose={() => setParams({}, { replace: true })} />
      )}
    </>
  );
}
