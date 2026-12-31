import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/**
 * Collects remarks (and, where asked, the days to restore) for one action. It
 * stays open when the server refuses, so nothing typed is lost.
 */
export default function LeaveActionDialog({ action, maxDays, onSubmit, onClose }) {
  const [remarks, setRemarks] = useState("");
  const [restoreDays, setRestoreDays] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (action.remarksRequired && !remarks.trim()) {
      setError(`Please enter your ${action.remarksLabel.toLowerCase()}`);
      return;
    }
    setError("");
    setSaving(true);
    try {
      await onSubmit({ remarks: remarks.trim(), restoreDays });
    } catch (failure) {
      setError(failure.message);
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{action.title}</DialogTitle>
            <DialogDescription>{action.description}</DialogDescription>
          </DialogHeader>
          {maxDays > 0 && (
            <div>
              <Label htmlFor="restore-days" className="mb-1.5 block">Days to restore *</Label>
              <Input id="restore-days" type="number" min="0" max={maxDays} step="any" required
                value={restoreDays} onChange={(e) => setRestoreDays(e.target.value)} />
              <p className="mt-1 text-xs text-muted-foreground">
                This leave has already started. Enter how many of its {maxDays} day(s) to return to the balance.
              </p>
            </div>
          )}
          {action.remarksLabel && <div>
            <Label htmlFor="leave-remarks" className="mb-1.5 block">
              {action.remarksLabel}{action.remarksRequired ? " *" : " (optional)"}
            </Label>
            <Textarea id="leave-remarks" maxLength={2000} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
          </div>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Close</Button>
            <Button type="submit" variant={action.variant || "default"} disabled={saving}>
              {saving ? "Saving..." : action.label}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
