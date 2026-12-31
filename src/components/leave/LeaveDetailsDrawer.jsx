import React, { useCallback, useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { invokeFunction } from "@/lib/invokeFunction";
import { actionCall, actionGroups, canViewTeamRequest, daysToAsk, fetchNeedsAdmin, isOwn, outcomeText } from "@/lib/leaveActions";
import { formatDates } from "@/lib/leaveTimeline";
import ApprovalTimeline from "@/components/leave/ApprovalTimeline";
import LeaveActionDialog from "@/components/leave/LeaveActionDialog";
import LeaveStatus from "@/components/leave/LeaveStatus";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/use-toast";

const initials = (name) => name.split(/[\s@]+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();

function Summary({ request, leaveType }) {
  const name = request.employee_name || request.employee_email || "?";
  return (
    <>
      <div className="flex items-center gap-3">
        <Avatar className="h-12 w-12">
          <AvatarFallback className="bg-primary/10 text-primary">{initials(name)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="break-words font-semibold">{name}</p>
          <p className="break-words text-sm text-muted-foreground">{request.department || request.employee_email}</p>
        </div>
      </div>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm font-medium">
        <span>{leaveType || "Leave"}</span><span aria-hidden="true" className="text-border">|</span>
        <span>{formatDates(request.from_date, request.to_date)}</span><span aria-hidden="true" className="text-border">|</span>
        <span>{request.days} day{request.days === 1 ? "" : "s"}</span>
      </p>
      <LeaveStatus request={request} />
      {request.reason && (
        <div>
          <p className="text-xs text-muted-foreground">Reason</p>
          <p className="whitespace-pre-wrap break-words text-sm">{request.reason}</p>
        </div>
      )}
    </>
  );
}

/** Shows one request, always freshly loaded, with whatever this user may do. */
export default function LeaveDetailsDrawer({ requestId, onLoaded, onChanged, onClose, readOnly = false }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [request, setRequest] = useState(null);
  const [leaveType, setLeaveType] = useState("");
  const [forHr, setForHr] = useState(false);
  const [failed, setFailed] = useState(false);
  const [action, setAction] = useState(null);

  const load = useCallback(async (isCurrent = () => true) => {
    try {
      const loaded = await base44.entities.LeaveRequest.get(requestId);
      if (!isOwn(loaded, user) && !canViewTeamRequest(loaded, user)) {
        if (isCurrent()) { setRequest(null); setFailed(true); }
        return;
      }
      const [type, needsAdmin] = await Promise.all([
        base44.entities.LeaveType.get(loaded.leave_type_id).catch(() => null),
        readOnly ? new Set() : fetchNeedsAdmin(["pending", "approved", "cancellation_pending"].includes(loaded.status) ? [loaded] : [], user),
      ]);
      if (!isCurrent()) return;
      setForHr(needsAdmin.has(loaded.id));
      onLoaded(loaded);
      setRequest(loaded);
      setLeaveType(type?.name || "");
    } catch {
      if (isCurrent()) setFailed(true);
    }
  }, [requestId, user, onLoaded, readOnly]);

  useEffect(() => {
    let current = true;
    setRequest(null);
    setFailed(false);
    setAction(null);
    load(() => current);
    return () => { current = false; };
  }, [load]);

  const submit = async (input) => {
    const [fn, payload] = actionCall(request, action, input);
    const result = await invokeFunction(fn, payload);
    setAction(null);
    toast({ title: outcomeText(action, result) });
    onChanged();
    await load();
  };

  const groups = request && !readOnly ? actionGroups(request, user, forHr) : [];
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="border-b p-5 text-left">
          <SheetTitle>Leave Details</SheetTitle>
          <SheetDescription className="sr-only">Leave request, approval timeline and available actions</SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {failed && <p className="text-sm text-muted-foreground">This leave request does not exist, or you do not have access to it.</p>}
          {!failed && !request && <p className="text-sm text-muted-foreground">Loading...</p>}
          {request && (
            <>
              <Summary request={request} leaveType={leaveType} />
              <h3 className="border-t pt-4 font-semibold">Approval Timeline</h3>
              <ApprovalTimeline request={request} userEmail={user?.email} />
            </>
          )}
        </div>
        {groups.length > 0 && (
          <div className="space-y-4 border-t p-5">
            {groups.map(({ group, title, hint, actions }) => (
              <div key={group}>
                {title && <p className="font-semibold">{title}</p>}
                {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
                <div className={`flex gap-2 ${title ? "mt-3" : ""}`}>
                  {actions.map((a) => (
                    <Button key={a.key} className={`flex-1 ${a.variant ? "text-destructive hover:text-destructive" : ""}`}
                      variant={a.variant ? "outline" : "default"} onClick={() => setAction(a)}>
                      {a.label}
                    </Button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        {action && (
          <LeaveActionDialog action={action} maxDays={daysToAsk(request, action)}
            onSubmit={submit} onClose={() => setAction(null)} />
        )}
      </SheetContent>
    </Sheet>
  );
}
