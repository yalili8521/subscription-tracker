import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { GmailStatus, GmailScanResult } from "@shared/schema";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Mail, MailOpen, ShieldCheck, Search, Unplug, Loader2, ClipboardList } from "lucide-react";

export default function EmailsPage() {
  const { toast } = useToast();
  const [lastScan, setLastScan] = useState<GmailScanResult | null>(null);

  // Check if we just returned from OAuth
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("gmail_connected") === "true") {
      toast({ title: "Gmail connected successfully!" });
      window.history.replaceState({}, "", window.location.pathname);
      queryClient.invalidateQueries({ queryKey: ["/api/gmail?action=status"] });
    }
    if (params.get("gmail_error")) {
      toast({ title: "Gmail connection failed", description: `Error: ${params.get("gmail_error")}`, variant: "destructive" });
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  const { data: gmailStatus, isLoading: statusLoading } = useQuery<GmailStatus>({ queryKey: ["/api/gmail?action=status"] });

  const connectMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("GET", "/api/gmail?action=auth");
      return (await res.json()).url as string;
    },
    onSuccess: (url) => { window.location.href = url; },
    onError: (err: Error) => toast({ title: "Failed to start Gmail connection", description: err.message, variant: "destructive" }),
  });

  const scanMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/gmail?action=scan");
      return res.json() as Promise<GmailScanResult>;
    },
    onSuccess: (data) => {
      setLastScan(data);
      queryClient.invalidateQueries({ queryKey: ["/api/proposals"] });
      toast({ title: "Scan complete", description: `${data.scanned} emails read, ${data.proposed} proposals added to the review queue` });
    },
    onError: (err: Error) => toast({ title: "Scan failed", description: err.message, variant: "destructive" }),
  });

  const disconnectMutation = useMutation({
    mutationFn: (email: string) => apiRequest("POST", `/api/gmail?action=disconnect&email=${encodeURIComponent(email)}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/gmail?action=status"] });
      toast({ title: "Gmail account disconnected" });
    },
  });

  if (statusLoading) {
    return (
      <div className="p-6 space-y-4">
        {[1, 2].map((i) => <Skeleton key={i} className="h-20 rounded-lg" />)}
      </div>
    );
  }

  const isConnected = gmailStatus?.connected ?? false;
  const accounts = gmailStatus?.accounts || [];

  return (
    <div className="p-6 max-w-3xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight" data-testid="emails-title">Gmail import</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Billing emails are redacted, read by a model, and land in the review queue as proposals. Nothing is saved until you approve it.
        </p>
      </div>

      <Card className="mb-6">
        <CardContent className="p-4 space-y-3">
          {accounts.map((account) => (
            <div key={account} className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-md flex items-center justify-center bg-green-500/10">
                <ShieldCheck className="w-4 h-4 text-green-600" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium">Gmail connected</p>
                <p className="text-xs text-muted-foreground truncate">{account}</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => disconnectMutation.mutate(account)} disabled={disconnectMutation.isPending} className="text-muted-foreground">
                <Unplug className="w-3.5 h-3.5" />
              </Button>
            </div>
          ))}

          <div className="flex items-center gap-3">
            {isConnected && (
              <Button variant="default" size="sm" onClick={() => scanMutation.mutate()} disabled={scanMutation.isPending} data-testid="scan-btn">
                {scanMutation.isPending ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : <Search className="w-3.5 h-3.5 mr-1.5" />}
                {scanMutation.isPending ? "Scanning..." : "Scan for billing emails"}
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => connectMutation.mutate()} disabled={connectMutation.isPending} data-testid="connect-email-btn">
              {connectMutation.isPending ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : <Mail className="w-3.5 h-3.5 mr-1.5" />}
              {accounts.length > 0 ? "Add another Gmail" : "Connect Gmail"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {lastScan && (
        <Card className="mb-6">
          <CardContent className="p-4 flex items-start gap-3">
            <div className="w-9 h-9 rounded-md flex items-center justify-center bg-primary/10 shrink-0">
              <ClipboardList className="w-4 h-4 text-primary" />
            </div>
            <div className="flex-1 text-sm">
              <p className="font-medium">
                {lastScan.scanned} emails read · {lastScan.proposed} proposals added{lastScan.blocked > 0 ? ` (${lastScan.blocked} blocked by guardrails)` : ""} · {lastScan.skipped} already known or superseded
              </p>
              {lastScan.errors.length > 0 && (
                <p className="text-xs text-muted-foreground mt-1">{lastScan.errors.length} message(s) could not be analysed: {lastScan.errors[0]}</p>
              )}
              <Link href="/review" className="text-xs underline mt-1 inline-block">Open the review queue</Link>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="bg-accent/50 border border-border rounded-lg p-4">
        <div className="flex items-start gap-3">
          <MailOpen className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-medium">How it works</p>
            <p className="text-xs text-muted-foreground mt-1 max-w-lg">
              The scan reads the last 90 days of receipts and invoices. Addresses, card numbers and dates are redacted before the
              subject and up to 12 billing lines go to the model, which proposes a service name, amount, currency and billing cycle
              with a confidence score. Deterministic guardrails check each proposal, and you approve, edit or reject it in the
              review queue with a reason. Every step is written to an append-only audit log.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
