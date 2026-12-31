// Approved leave stays in effect until HR has agreed to cancel it.
export const isApprovedLeave = (request) => ["approved", "cancellation_pending"].includes(request.status);
