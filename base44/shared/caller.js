/** An expected failure whose message is safe to show to the caller. */
export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expected = true;
  }
}

export const nullOn = (status) => (error) => {
  if (error.status === status) return null;
  throw error;
};

export async function requireUser(base44) {
  const user = await base44.auth.me().catch(nullOn(401));
  if (!user) throw new RequestError(401, "Unauthorized");
  if (user.is_active === false) throw new RequestError(403, "This account has been deactivated");
  return user;
}

export function requireId(value, name) {
  if (typeof value !== "string" || !value) {
    throw new RequestError(400, `${name} must be a non-empty string`);
  }
  return value;
}

export async function findEmployeeByEmail(entities, email) {
  const matches = await entities.Employee.filter({ work_email: email }, "created_date", 2);
  if (matches.length > 1) {
    throw new RequestError(409, "More than one employee record uses this work email");
  }
  if (matches.length === 0) throw new RequestError(404, "No employee record found");
  return matches[0];
}

/** Runs a handler and turns every outcome into a Response. */
export async function respond(name, handler) {
  try {
    return Response.json(await handler());
  } catch (error) {
    if (error.expected) return Response.json({ error: error.message }, { status: error.status });
    console.error(`${name} failed:`, error);
    if (error.status === 429) {
      return Response.json({ error: "Too many requests, please try again shortly" }, { status: 429 });
    }
    return Response.json({ error: "Something went wrong, please try again" }, { status: 500 });
  }
}
