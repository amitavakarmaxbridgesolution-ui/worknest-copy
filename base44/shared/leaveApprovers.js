// Works out who must approve an employee's leave, using only existing mappings:
//   team_lead : Employee.team_id -> Team.team_lead_id
//   manager   : ProjectMember -> active Project.manager_id (all distinct managers)
//   hr        : Employee.role "HR Manager" (same branch first, then company-wide),
//               otherwise the head of the HR department
// Employee.role is organisational data here; login roles remain admin / user.

const PAGE_SIZE = 500;
const HR_ROLE = "HR Manager";
const EXITED_STATUSES = ["Resigned", "Terminated"];

export const normalize = (value) => String(value ?? "").trim().toLowerCase();

const isActive = (record) => !!record && record.status !== "inactive";

export const isSamePerson = (a, b) =>
  a.id === b.id ||
  (normalize(a.work_email) !== "" && normalize(a.work_email) === normalize(b.work_email));

// An approver needs a work email: it is the only link between Employee and User.
export const canApprove = (employee) =>
  isActive(employee) &&
  !EXITED_STATUSES.includes(employee.employment_status) &&
  normalize(employee.work_email) !== "";

const isHrDepartment = (department) =>
  isActive(department) &&
  (normalize(department.code) === "hr" || normalize(department.name) === "human resources");

const toApprover = (employee) => ({
  employee_id: employee.id,
  name: `${employee.first_name || ""} ${employee.last_name || ""}`.trim(),
  email: employee.work_email.trim(),
});

/**
 * Pure resolution step. Nobody is asked twice: HR is settled first, because HR
 * must stay the final level, so someone who is also a team lead or manager
 * approves as HR. Between the other two levels the earliest one wins.
 * Team lead and manager levels left empty are omitted.
 *
 * `excluded` lists people who may not act again (they already approved).
 * needs_admin is true when no HR person can act; HR is the final authority, so
 * that gap is reported rather than silently skipped.
 */
export function resolveLeaveApprovers({
  employee, team, projects = [], hrManagers = [], departments = [], people = [], excluded = [],
}) {
  const byId = new Map([...people, ...hrManagers].map((person) => [person.id, person]));
  const chosen = [employee, ...excluded];

  const take = (candidates) => {
    const added = [];
    for (const candidate of candidates.filter(canApprove)) {
      if (!chosen.some((person) => isSamePerson(person, candidate))) {
        chosen.push(candidate);
        added.push(candidate);
      }
    }
    return added;
  };

  const hrByRole = hrManagers.filter((person) => person.role === HR_ROLE);
  const hrPools = [
    hrByRole.filter((person) => employee.branch_id && person.branch_id === employee.branch_id),
    hrByRole,
    departments.filter(isHrDepartment).map((d) => byId.get(d.head_employee_id)),
  ];
  let hr = [];
  for (const pool of hrPools) {
    hr = take(pool);
    if (hr.length > 0) break;
  }

  const teamLeads = take(isActive(team) ? [byId.get(team.team_lead_id)] : []);
  const managers = take(
    projects.filter((p) => p.status === "active").map((p) => byId.get(p.manager_id)),
  );

  const levels = [
    { level: "team_lead", approvers: teamLeads },
    { level: "manager", approvers: managers },
    { level: "hr", approvers: hr },
  ]
    .filter(({ approvers }) => approvers.length > 0)
    .map(({ level, approvers }, index) => ({
      level,
      order: index + 1,
      approvers: approvers.map(toApprover),
    }));

  return { levels, needs_admin: hr.length === 0 };
}

export async function filterAll(entity, query) {
  const rows = [];
  for (;;) {
    const page = await entity.filter(query, "created_date", PAGE_SIZE, rows.length);
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

export const byIds = (entity, ids) => {
  const unique = [...new Set(ids.filter(Boolean))];
  return unique.length > 0 ? filterAll(entity, { id: { $in: unique } }) : [];
};

/**
 * Which of these requests have no HR Manager able to decide them, so that an
 * admin may. Uses the same rules as the workflow, loading the HR staff once.
 */
export async function findRequestsWithoutHr(entities, requests) {
  const [hrManagers, departments, employees] = await Promise.all([
    filterAll(entities.Employee, { role: HR_ROLE }),
    filterAll(entities.Department, {}),
    byIds(entities.Employee, requests.map((request) => request.employee_id)),
  ]);
  const people = await byIds(
    entities.Employee, departments.filter(isHrDepartment).map((d) => d.head_employee_id),
  );
  return requests.filter((request) => {
    const employee = employees.find((person) => person.id === request.employee_id);
    if (!employee) return false;
    // Whoever approved at an earlier level cannot approve again as HR.
    const excluded = request.status !== "pending" ? [] : (request.approvals ?? [])
      .filter((row) => row.status === "approved" && row.level !== "hr")
      .map((row) => ({ id: row.approver_id, work_email: row.approver_email }));
    return resolveLeaveApprovers({ employee, hrManagers, departments, people, excluded }).needs_admin;
  });
}

/** Loads the mappings for one employee and resolves the approvers. */
export async function findLeaveApprovers(entities, employee, excluded = []) {
  const [teams, memberships, hrManagers, departments] = await Promise.all([
    byIds(entities.Team, [employee.team_id]),
    filterAll(entities.ProjectMember, { employee_id: employee.id }),
    filterAll(entities.Employee, { role: HR_ROLE }),
    filterAll(entities.Department, {}),
  ]);
  const projects = await byIds(entities.Project, memberships.map((m) => m.project_id));
  const people = await byIds(entities.Employee, [
    ...teams.map((t) => t.team_lead_id),
    ...projects.map((p) => p.manager_id),
    ...departments.filter(isHrDepartment).map((d) => d.head_employee_id),
  ]);
  return resolveLeaveApprovers({
    employee, team: teams[0], projects, hrManagers, departments, people, excluded,
  });
}
