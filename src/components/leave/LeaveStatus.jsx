import React from "react";
import LeaveStatusBadge from "@/components/leave/LeaveStatusBadge";
import { statusSummary } from "@/lib/leaveTimeline";

/** Status badge with the approval progress underneath. */
export default function LeaveStatus({ request }) {
  const { label, detail } = statusSummary(request);
  return (
    <div>
      <LeaveStatusBadge status={request.status} label={label} />
      {detail && <p className="mt-0.5 whitespace-nowrap text-xs text-muted-foreground">{detail}</p>}
    </div>
  );
}
