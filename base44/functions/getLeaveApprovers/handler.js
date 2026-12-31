import {
  RequestError, findEmployeeByEmail, nullOn, requireId, requireUser,
} from "../../shared/caller.js";
import { byIds, findLeaveApprovers, findRequestsWithoutHr } from "../../shared/leaveApprovers.js";

const MAX_REQUESTS = 500;

// Tells an admin which requests they may decide because no HR Manager can.
async function listRequestsWithoutHr(entities, user, ids) {
  if (user.role !== "admin") throw new RequestError(403, "Only an admin can check this");
  if (!Array.isArray(ids) || ids.length > MAX_REQUESTS) {
    throw new RequestError(400, `request_ids must be a list of at most ${MAX_REQUESTS} ids`);
  }
  ids.forEach((id) => requireId(id, "request_ids"));
  const requests = await findRequestsWithoutHr(entities, await byIds(entities.LeaveRequest, ids));
  return { needs_admin: requests.map((request) => request.id) };
}

// Users see the approvers for their own leave; admins may pass any employee_id.
export async function handleGetLeaveApprovers(base44, body) {
  const user = await requireUser(base44);
  // Employees can only read their own Employee record, so the lookup needs the
  // service role. Only approver names and emails are returned.
  const { entities } = base44.asServiceRole;
  if (body?.request_ids !== undefined) return listRequestsWithoutHr(entities, user, body.request_ids);
  const requestedId = body?.employee_id;
  if (requestedId !== undefined) requireId(requestedId, "employee_id");

  let employee;
  if (requestedId && user.role === "admin") {
    employee = await entities.Employee.get(requestedId).catch(nullOn(404));
    if (!employee) throw new RequestError(404, "No employee record found");
  } else {
    employee = await findEmployeeByEmail(entities, user.email);
    if (requestedId && requestedId !== employee.id) {
      throw new RequestError(403, "You can only view approvers for your own leave");
    }
  }
  return { employee_id: employee.id, ...(await findLeaveApprovers(entities, employee)) };
}
