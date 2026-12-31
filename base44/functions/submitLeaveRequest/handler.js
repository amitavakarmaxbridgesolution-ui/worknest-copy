import {
  RequestError, findEmployeeByEmail, nullOn, requireId, requireUser,
} from "../../shared/caller.js";
import { findLeaveApprovers, normalize } from "../../shared/leaveApprovers.js";
import { findBalance, leaveDays } from "../../shared/leaveBalance.js";
import { notifyLeaveChange } from "../../shared/leaveNotifications.js";
import { startWorkflow } from "../../shared/leaveWorkflow.js";

// Employees submit their own leave; admins may submit for any employee.
export async function handleSubmitLeaveRequest(base44, body, { appUrl } = {}) {
  const user = await requireUser(base44);
  const { entities } = base44.asServiceRole;

  const leaveTypeId = requireId(body?.leave_type_id, "leave_type_id");
  const days = leaveDays(body);
  if (body.reason !== undefined && typeof body.reason !== "string") {
    throw new RequestError(400, "Reason must be text");
  }
  const email = body.employee_email
    ? requireId(body.employee_email, "employee_email").trim() : user.email;
  const isSelf = normalize(email) === normalize(user.email);
  if (!isSelf && user.role !== "admin") {
    throw new RequestError(403, "You can only request leave for yourself");
  }

  const employee = await findEmployeeByEmail(entities, isSelf ? user.email : email);
  const leaveType = await entities.LeaveType.get(leaveTypeId).catch(nullOn(404));
  if (!leaveType) throw new RequestError(404, "Leave type not found");
  await findBalance(entities, { employee, leaveTypeId, days, required: false });
  const approvers = await findLeaveApprovers(entities, employee);
  const department = employee.department_id
    ? await entities.Department.get(employee.department_id).catch(nullOn(404)) : null;

  const request = await entities.LeaveRequest.create({
    employee_email: employee.work_email,
    employee_id: employee.id,
    // Approvers cannot open employee records, so the request carries these.
    employee_name: `${employee.first_name || ""} ${employee.last_name || ""}`.trim(),
    department: department?.name ?? "",
    leave_type_id: leaveTypeId,
    from_date: body.from_date,
    to_date: body.to_date,
    days,
    reason: body.reason ?? "",
    status: "pending",
    submitted_by: user.email,
    workflow_version: 1,
    ...startWorkflow(approvers, new Date().toISOString()),
  });
  await notifyLeaveChange(base44, request, user, appUrl);
  return { request, needs_admin: approvers.needs_admin };
}
