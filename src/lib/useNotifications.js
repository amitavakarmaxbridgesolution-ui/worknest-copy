import { useCallback, useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";

/** The signed-in user's own notifications, newest first. */
export function useNotifications(limit, refreshMs) {
  const { user } = useAuth();
  const email = user?.email;
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!email) return;
    try {
      setItems(await base44.entities.Notification.filter({ user_email: email }, "-created_date", limit));
    } catch { /* keep what is already shown */ } finally { setLoading(false); }
  }, [email, limit]);

  useEffect(() => {
    load();
    if (!refreshMs) return undefined;
    const timer = setInterval(load, refreshMs);
    return () => clearInterval(timer);
  }, [load, refreshMs]);

  const markRead = async (item) => {
    await base44.entities.Notification.update(item.id, { read: true });
    await load();
  };

  return { items, loading, load, markRead };
}

/** Only pages of this app: a link stored on a record must not lead elsewhere. */
export const internalLink = (link) => (/^\/(?![/\\])/.test(link || "") ? link : "");
