import React from "react";
import { Ban, Check, Circle, Clock, X } from "lucide-react";
import LeaveStatusBadge from "@/components/leave/LeaveStatusBadge";
import { sameEmail } from "@/lib/leaveActions";
import { buildTimeline } from "@/lib/leaveTimeline";

const MARKERS = {
  done: { Icon: Check, cls: "bg-slate-200 text-slate-700" },
  approved: { Icon: Check, cls: "bg-emerald-100 text-emerald-700" },
  rejected: { Icon: X, cls: "bg-rose-100 text-rose-700" },
  pending: { Icon: Clock, cls: "bg-amber-100 text-amber-700" },
  cancelled: { Icon: Ban, cls: "bg-slate-200 text-slate-600" },
};
const UPCOMING = { Icon: Circle, cls: "bg-slate-100 text-slate-400" };

const time = (value) => (value ? new Date(value).toLocaleString() : "");

function Meta({ by, at, tag }) {
  const parts = [by, tag, time(at)].filter(Boolean);
  return parts.length > 0 && <p className="text-xs text-muted-foreground break-words">{parts.join(" · ")}</p>;
}

const Remarks = ({ text }) => (
  text ? <p className="mt-1 text-sm whitespace-pre-wrap break-words">“{text}”</p> : null
);

export default function ApprovalTimeline({ request, userEmail }) {
  const events = buildTimeline(request);
  return (
    <ol aria-label="Approval timeline">
      {events.map((event, i) => {
        const { Icon, cls } = MARKERS[event.status] || UPCOMING;
        return (
          <li key={event.key} className="relative flex gap-3 pb-5 last:pb-0">
            {i < events.length - 1 && <span aria-hidden="true" className="absolute left-3 top-7 bottom-1 w-px bg-border" />}
            <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${cls}`}>
              <Icon className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium leading-6">
                {event.title}
                {event.progress && <LeaveStatusBadge status={event.status} label={event.progress} />}
              </p>
              <Meta by={event.by} at={event.at} tag={event.tag} />
              {event.note && <p className="text-xs text-muted-foreground">{event.note}</p>}
              <Remarks text={event.remarks} />
              {event.people && (
                <ul className="mt-1 space-y-2">
                  {event.people.map((person) => (
                    <li key={person.key} className="rounded-md border px-3 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 break-words text-sm">{person.name}{sameEmail(person.email, userEmail) ? " (you)" : ""}</span>
                        <LeaveStatusBadge status={person.status} label={person.label} />
                      </div>
                      <Meta at={person.at} tag={person.tag} />
                      <Remarks text={person.remarks} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
