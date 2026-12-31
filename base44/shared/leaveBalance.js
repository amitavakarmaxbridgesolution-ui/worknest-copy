// balance = total entitlement, used = consumed leave, available = balance - used.
// Base44 only guarantees atomicity for one record at a time, so every change to
// `used` is written together with a marker in deduction_log: the same request can
// never be deducted, or restored, twice.
import { RequestError, nullOn } from "./caller.js";

const DAY_MS = 86400000;

function parseDate(value, name) {
  const time = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(`${value}T00:00:00Z`) : NaN;
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new RequestError(400, `${name} must be a valid date`);
  }
  return time;
}

/** Validates the period; days defaults to the inclusive number of calendar days. */
export function leaveDays({ from_date, to_date, days }) {
  const span = (parseDate(to_date, "To date") - parseDate(from_date, "From date")) / DAY_MS + 1;
  if (span < 1) throw new RequestError(400, "To date cannot be before from date");
  if (days === undefined || days === null || days === "") return span;
  const count = Number(days);
  if (!Number.isFinite(count) || count <= 0) {
    throw new RequestError(400, "Days must be greater than zero");
  }
  if (count > span) {
    throw new RequestError(400, `Days cannot exceed the ${span} calendar day(s) in the selected period`);
  }
  return count;
}

const number = (value) => value ?? 0;

export const availableDays = (balance) => balance.balance - number(balance.used);

function invalidNumbers(balance) {
  const valid = [balance.balance, number(balance.used)].every((n) => Number.isFinite(n) && n >= 0);
  return valid ? null : new RequestError(409, "The leave balance record contains an invalid number");
}

const insufficient = (balance, days) => (availableDays(balance) >= days ? null : new RequestError(
  409, `Insufficient leave balance: ${Math.max(0, availableDays(balance))} day(s) available, ${days} requested`,
));

/**
 * Finds the balance to deduct from and checks that it covers the leave. Returns
 * null when there is none; with `required`, that is an error for paid leave.
 */
export async function findBalance(entities, { employee, leaveTypeId, days, required }) {
  const rows = await entities.LeaveBalance.filter({
    leave_type_id: leaveTypeId,
    $or: [{ employee_id: employee.id }, { employee_email: employee.work_email }],
  }, "created_date", 2);
  if (rows.length > 1) {
    throw new RequestError(409, "This employee has more than one balance for this leave type");
  }
  const balance = rows[0];
  if (!balance) {
    if (!required) return null;
    const type = await entities.LeaveType.get(leaveTypeId).catch(nullOn(404));
    if (type && String(type.is_paid) === "false") return null;
    throw new RequestError(409, "No leave balance is set up for this employee and leave type");
  }
  const failure = invalidNumbers(balance) ?? insufficient(balance, days);
  if (failure) throw failure;
  return balance;
}

/**
 * Changes `used` at most once per marker. Returns null on success, or the reason
 * it could not. The write only succeeds if balance and used still hold the values
 * that were checked. A failed attempt is voided on the record itself, so a slower
 * duplicate of that attempt cannot take effect after the request is reopened.
 */
async function applyOnce(entities, { balanceId, marker, attempt, change, check }) {
  const voided = `void:${marker}:${attempt}`;
  const unapplied = { $nin: [marker, voided] };
  for (let i = 0; i < 10; i += 1) {
    const balance = await entities.LeaveBalance.get(balanceId).catch(nullOn(404));
    if (!balance) return new RequestError(409, "The leave balance record no longer exists");
    const log = balance.deduction_log ?? [];
    if (log.includes(marker)) return null;
    const failure = invalidNumbers(balance) ?? check(balance, log);
    if (log.includes(voided)) {
      return failure ?? new RequestError(409, "The leave balance has changed, please try again");
    }
    if (failure) {
      await entities.LeaveBalance.updateMany(
        { id: balanceId, deduction_log: unapplied }, { $addToSet: { deduction_log: voided } },
      );
    } else {
      const { updated } = await entities.LeaveBalance.updateMany(
        { id: balanceId, balance: balance.balance, used: balance.used ?? null, deduction_log: unapplied },
        { $set: { used: number(balance.used) + change }, $addToSet: { deduction_log: marker } },
      );
      if (updated === 1) return null;
    }
  }
  throw new RequestError(503, "The leave balance could not be updated, please try again");
}

/** Final approval: adds the days to `used`. */
export const deductOnce = (entities, { balanceId, requestId, attempt, days }) =>
  applyOnce(entities, {
    balanceId, attempt, marker: requestId, change: days,
    check: (balance) => insufficient(balance, days),
  });

/** Cancellation of approved leave: takes the days off `used` again. */
export const restoreOnce = (entities, { balanceId, requestId, attempt, days }) =>
  applyOnce(entities, {
    balanceId, attempt, marker: `restored:${requestId}`, change: -days,
    check: (balance, log) => {
      if (!log.includes(requestId)) {
        return new RequestError(409, "This leave was never deducted from the balance record");
      }
      return number(balance.used) >= days ? null : new RequestError(
        409, `Only ${number(balance.used)} used day(s) are recorded, so ${days} cannot be restored; correct the balance first`,
      );
    },
  });
