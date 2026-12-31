import React, { useCallback, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { invokeFunction } from "@/lib/invokeFunction";
import { isOwn } from "@/lib/leaveActions";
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

export default function LeaveRequests() {
  const { user } = useAuth();
  // The open request lives in the address, so notifications can link to it.
  const [params, setParams] = useSearchParams();
  const requestId = params.get("request");
  const [refreshKey, setRefreshKey] = useState(0);
  const [tab, setTab] = useState("mine");

  // A link opens the request over the tab it belongs to.
  const showTabOf = useCallback((row) => setTab(isOwn(row, user) ? "mine" : "team"), [user]);

  const tabs = [
    { value: "mine", label: "My Leave" },
    { value: "team", label: "Team Requests" },
  ];
  const quickFilter = {
    tab: "team", label: "Pending My Approval",
  };

  return (
    <>
      <CrudPage entityName="LeaveRequest" title="Leave Request" description="Leave applications and approvals"
        columns={columns} formFields={user?.role === "admin" ? adminFields : requestFields} editFields={editFields}
        canModify={user?.role === "admin"} searchKeys={["employee_name", "employee_email", "reason"]}
        onCreate={submitRequest} onView={(row) => setParams({ request: row.id })} refreshKey={refreshKey} filters={filters}
        tabs={tabs} tab={tab} onTabChange={setTab} quickFilter={quickFilter} loadPage={loadPage}
        defaultValues={{ employee_email: user?.email, status: "pending" }}
      />
      {requestId && (
        <LeaveDetailsDrawer requestId={requestId} onLoaded={showTabOf} onChanged={() => setRefreshKey((k) => k + 1)}
          onClose={() => setParams({}, { replace: true })} />
      )}
    </>
  );
}
