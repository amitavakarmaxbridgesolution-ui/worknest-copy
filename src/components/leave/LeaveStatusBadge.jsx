import React from "react";
import { Badge } from "@/components/ui/badge";
import { statusLabel } from "@/lib/leaveTimeline";

const COLORS = {
  pending: "bg-amber-100 text-amber-700 hover:bg-amber-100",
  approved: "bg-emerald-100 text-emerald-700 hover:bg-emerald-100",
  rejected: "bg-rose-100 text-rose-700 hover:bg-rose-100",
  cancellation_pending: "bg-orange-100 text-orange-700 hover:bg-orange-100",
};
const NEUTRAL = "bg-slate-100 text-slate-600 hover:bg-slate-100";

export default function LeaveStatusBadge({ status, label }) {
  return (
    <Badge className={`${COLORS[status] || NEUTRAL} border-0 whitespace-nowrap`}>
      {label || statusLabel(status) || "—"}
    </Badge>
  );
}
