import React from "react";
import { Link } from "react-router-dom";
import { internalLink, useNotifications } from "@/lib/useNotifications";
import PageHeader from "@/components/PageHeader";
import { Card } from "@/components/ui/card";
import { Bell } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";

export default function Notifications() {
  const { toast } = useToast();
  const { items, loading, markRead } = useNotifications(200);

  const read = async (n) => {
    try { await markRead(n); } catch (e) {
      toast({ title: "Failed", description: e.message, variant: "destructive" });
    }
  };

  return (
    <div>
      <PageHeader title="Notifications" description="Your in-app alerts" />
      {loading && <p className="text-sm text-muted-foreground">Loading...</p>}
      {!loading && items.length === 0 && (
        <Card className="p-10 text-center text-sm text-muted-foreground">No notifications yet.</Card>
      )}
      <div className="space-y-2 max-w-2xl">
        {items.map((n) => (
          <Card key={n.id} className={`p-4 flex items-start gap-3 ${n.read ? "opacity-60" : ""}`}>
            <div className="h-9 w-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0"><Bell className="h-4 w-4" /></div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">{n.title}</p>
              {n.body && <p className="text-sm text-muted-foreground mt-0.5 whitespace-pre-line break-words">{n.body}</p>}
              <p className="text-xs text-muted-foreground mt-1">{n.created_date ? new Date(n.created_date).toLocaleString() : ""}{n.resolved ? " · Resolved" : ""}</p>
              {internalLink(n.link) && (
                <Link to={internalLink(n.link)} onClick={() => !n.read && read(n)} className="text-xs text-primary font-medium underline-offset-4 hover:underline">
                  View Request
                </Link>
              )}
            </div>
            {!n.read && <button onClick={() => read(n)} className="text-xs text-primary font-medium">Mark read</button>}
          </Card>
        ))}
      </div>
    </div>
  );
}