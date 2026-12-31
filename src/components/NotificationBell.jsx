import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, Bell } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { internalLink, useNotifications } from "@/lib/useNotifications";

const REFRESH_MS = 60_000;

export default function NotificationBell() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { items, load, markRead } = useNotifications(20, REFRESH_MS);
  const unread = items.filter((n) => !n.read);

  const view = (item) => {
    setOpen(false);
    navigate(internalLink(item.link));
    markRead(item).catch(() => { /* it simply stays unread */ });
  };

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) load(); }}>
      <PopoverTrigger aria-label={unread.length > 0 ? `Notifications, ${unread.length} unread` : "Notifications"}
        className="relative rounded-md p-2 hover:bg-muted">
        <Bell className="h-5 w-5 text-muted-foreground" />
        {unread.length > 0 && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-rose-500" />}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <p className="border-b px-4 py-3 font-semibold">Notifications</p>
        {unread.length === 0 && <p className="px-4 py-6 text-center text-sm text-muted-foreground">No unread notifications.</p>}
        <ul className="max-h-96 divide-y overflow-y-auto">
          {unread.map((n) => (
            <li key={n.id} className="flex gap-3 px-4 py-3">
              <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-blue-600" />
              <div className="min-w-0">
                <p className="text-sm font-medium">{n.title}</p>
                {n.body && <p className="whitespace-pre-line break-words text-sm text-muted-foreground">{n.body}</p>}
                {internalLink(n.link) && (
                  <button type="button" onClick={() => view(n)} className="mt-1 inline-flex items-center gap-1 text-sm font-medium text-blue-600 hover:underline">
                    View Request <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        <Link to="/notifications" onClick={() => setOpen(false)} className="block border-t px-4 py-2.5 text-center text-sm font-medium hover:bg-muted">
          View all
        </Link>
      </PopoverContent>
    </Popover>
  );
}
