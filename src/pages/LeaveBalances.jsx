import React from "react";
import CrudPage from "@/components/CrudPage";

// Total entitlement minus consumed leave.
const available = (r) => (Number(r.balance) || 0) - (Number(r.used) || 0);

const columns = [
  { key: "employee_email", label: "Employee" },
  { key: "leave_type_id", label: "Leave Type", render: (r, lk) => lk.LeaveType?.[r.leave_type_id] || "—" },
  { key: "balance", label: "Total Entitlement" },
  { key: "used", label: "Used" },
  { key: "available", label: "Available", value: available, render: available },
  { key: "carried", label: "Carried" },
];

const formFields = [
  { name: "employee_email", label: "Employee Email", type: "email", required: true },
  { name: "employee_id", label: "Employee", type: "select", optionsEntity: "Employee", optionsLabelFn: (r) => `${r.first_name} ${r.last_name}` },
  { name: "leave_type_id", label: "Leave Type", type: "select", optionsEntity: "LeaveType", optionsLabel: "name", required: true },
  { name: "balance", label: "Total Entitlement", type: "number" },
  { name: "used", label: "Used", type: "number" },
  { name: "carried", label: "Carried", type: "number" },
];

// Inputs give text, but approvals only calculate with real numbers.
const withNumbers = (values) => ({
  ...values,
  ...Object.fromEntries(["balance", "used", "carried"].map((key) => [key, Number(values[key]) || 0])),
});

export default function LeaveBalances() {
  return <CrudPage entityName="LeaveBalance" title="Leave Balance" description="Employee leave balances" columns={columns} formFields={formFields} searchKeys={["employee_email"]} defaultValues={{ balance: 0, used: 0, carried: 0 }} beforeSave={withNumbers} />;
}