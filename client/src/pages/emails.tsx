import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { ParsedEmail, GmailStatus, GmailScanResult } from "@shared/schema";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { useEffect, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Mail,
  MailOpen,
  Import,
  CheckCircle2,
  ShieldCheck,
  Search,
  Unplug,
  Loader2,
} from "lucide-react";

export default function EmailsPage() {
  const { toast } = useToast();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [justImported, setJustImported] = useState<Set<string>>(new Set());

  // Check if we just returned from OAuth
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("gmail_connected") === "true") {
      toast({ title: "Gmail connected successfully!" });
      // Clean the URL
      window.history.replaceState({}, "", window.location.pathname);
      queryClient.invalidateQueries({ queryKey: ["/api/gmail?action=status"] });
    }
    if (params.get("gmail_error")) {
      toast({
        title: "Gmail connection failed",
        description: `Error: ${params.get("gmail_error")}`,
        variant: "destructive",
      });
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  const { data: gmailStatus, isLoading: statusLoading } = useQuery<GmailStatus>({
    queryKey: ["/api/gmail?action=status"],
  });

  const { data: emails, isLoading } = useQuery<ParsedEmail[]>({
    queryKey: ["/api/emails"],
  });

  const connectMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("GET", "/api/gmail?action=auth");
      const data = await res.json();
      return data.url;
    },
    onSuccess: (url: string) => {
      window.location.href = url;
    },
    onError: (err: Error) => {
      toast({ title: "Failed to start Gmail connection", description: err.message, variant: "destructive" });
    },
  });

  const scanMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/gmail?action=scan");
      return res.json() as Promise<GmailScanResult>;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/emails"] });
      toast({
        title: "Email scan complete",
        description: `Scanned ${data.scanned} emails, found ${data.newDetected} new subscriptions`,
      });
    },
    onError: (err: Error) => {
      toast({ title: "Scan failed", description: err.message, variant: "destructive" });
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: (email: string) => apiRequest("POST", `/api/gmail?action=disconnect&email=${encodeURIComponent(email)}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/gmail?action=status"] });
      toast({ title: "Gmail account disconnected" });
    },
  });

  const importMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest("POST", `/api/emails?action=import&id=${id}`),
    onSuccess: (_data, id) => {
      setJustImported((prev) => new Set(prev).add(id));
      queryClient.invalidateQueries({ queryKey: ["/api/emails"] });
      queryClient.invalidateQueries({ queryKey: ["/api/subscriptions"] });
      toast({ title: "Subscription imported from email" });
    },
    onError: (err: Error) => {
      toast({
        title: "Import failed",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  if (isLoading || statusLoading) {
    return (
      <div className="p-6 space-y-4">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-20 rounded-lg" />
        ))}
      </div>
    );
  }

  const isConnected = gmailStatus?.connected ?? false;
  const accounts = gmailStatus?.accounts || [];
  const allEmails = emails || [];

  return (
    <div className="p-6 max-w-3xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight" data-testid="emails-title">
          Email Parser
        </h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Detect subscription charges from your email receipts
        </p>
      </div>

      {/* Connected accounts */}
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
              <Button
                variant="ghost"
                size="sm"
                onClick={() => disconnectMutation.mutate(account)}
                disabled={disconnectMutation.isPending}
                className="text-muted-foreground"
              >
                <Unplug className="w-3.5 h-3.5" />
              </Button>
            </div>
          ))}

          <div className="flex items-center gap-3">
            {isConnected && (
              <Button
                variant="default"
                size="sm"
                onClick={() => scanMutation.mutate()}
                disabled={scanMutation.isPending}
              >
                {scanMutation.isPending ? (
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5 mr-1.5" />
                )}
                {scanMutation.isPending ? "Scanning..." : "Scan All Emails"}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => connectMutation.mutate()}
              disabled={connectMutation.isPending}
              data-testid="connect-email-btn"
            >
              {connectMutation.isPending ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <Mail className="w-3.5 h-3.5 mr-1.5" />
              )}
              {accounts.length > 0 ? "Add Another Gmail" : "Connect Gmail"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Info banner */}
      {!isConnected && (
        <div className="bg-accent/50 border border-border rounded-lg p-4 mb-6">
          <div className="flex items-start gap-3">
            <MailOpen className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-medium">How it works</p>
              <p className="text-xs text-muted-foreground mt-1 max-w-lg">
                After connecting your email, click "Scan Emails" to search for billing receipts
                and payment confirmations. The app detects the service name, amount, and billing
                cycle. You can then import detected subscriptions with one click.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Detected subscriptions */}
      {allEmails.length > 0 && (
        <div className="mb-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-muted-foreground">
              Detected from emails ({allEmails.length})
            </h2>
            {allEmails.some((e) => e.imported === 0) && (
              <div className="flex items-center gap-2">
                <button
                  className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                  onClick={() => {
                    const pending = allEmails.filter((e) => e.imported === 0);
                    if (selectedIds.size === pending.length) {
                      setSelectedIds(new Set());
                    } else {
                      setSelectedIds(new Set(pending.map((e) => e.id)));
                    }
                  }}
                >
                  {selectedIds.size === allEmails.filter((e) => e.imported === 0).length ? "Deselect all" : "Select all"}
                </button>
                {selectedIds.size > 0 && (
                  <Button
                    size="sm"
                    onClick={async () => {
                      const ids = Array.from(selectedIds);
                      for (const id of ids) {
                        try { await importMutation.mutateAsync(id); } catch {}
                      }
                      setSelectedIds(new Set());
                    }}
                    disabled={importMutation.isPending}
                  >
                    <Import className="w-3.5 h-3.5 mr-1" />
                    Import {selectedIds.size} selected
                  </Button>
                )}
              </div>
            )}
          </div>
          <div className="space-y-2">
            {allEmails.map((email) => {
              const isImported = email.imported === 1 || justImported.has(email.id);
              return (
                <Card key={email.id} data-testid={`email-card-${email.id}`}>
                  <CardContent className="p-3 flex items-center gap-3">
                    {!isImported && (
                      <Checkbox
                        checked={selectedIds.has(email.id)}
                        onCheckedChange={(checked) => {
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (checked) next.add(email.id);
                            else next.delete(email.id);
                            return next;
                          });
                        }}
                        className="shrink-0"
                      />
                    )}
                    <a
                      href={(() => {
                        const acct = email.gmailAccount ? `u/${email.gmailAccount}/` : "";
                        const id = email.gmailThreadId || email.gmailMessageId;
                        return id ? `https://mail.google.com/mail/${acct}#all/${id}` : undefined;
                      })()}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`flex items-center gap-3 flex-1 min-w-0 ${email.gmailThreadId || email.gmailMessageId ? "cursor-pointer" : ""}`}
                      onClick={(e) => { if (!email.gmailThreadId && !email.gmailMessageId) e.preventDefault(); }}
                    >
                      <div className={`w-9 h-9 rounded-md flex items-center justify-center shrink-0 ${isImported ? "bg-green-500/10" : "bg-chart-4/10"}`}>
                        {isImported ? (
                          <CheckCircle2 className="w-4 h-4 text-green-600" />
                        ) : (
                          <Mail className="w-4 h-4 text-chart-4" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate hover:underline">
                          {email.detectedService || "Unknown"}
                        </p>
                        <p className="text-xs text-muted-foreground truncate">
                          {email.subject}
                        </p>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="text-xs text-muted-foreground truncate max-w-[180px]">
                            {email.sender}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            &middot;
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {email.date}
                          </span>
                        </div>
                      </div>
                    </a>
                    <div className="text-right shrink-0 flex items-center gap-3">
                      <div>
                        <p className="text-sm font-semibold tabular-nums">
                          {email.detectedAmount != null
                            ? `${email.detectedCurrency === "USD" || !email.detectedCurrency ? "$" : email.detectedCurrency + " "}${email.detectedAmount.toFixed(2)}`
                            : "—"}
                        </p>
                        <Badge variant="secondary" className="text-xs">
                          {email.detectedCycle || "unknown"}
                        </Badge>
                      </div>
                      <Button
                        size="sm"
                        variant={isImported ? "outline" : "secondary"}
                        onClick={() => importMutation.mutate(email.id)}
                        disabled={importMutation.isPending || isImported}
                        data-testid={`import-email-${email.id}`}
                      >
                        {isImported ? (
                          <CheckCircle2 className="w-3.5 h-3.5 mr-1 text-green-600" />
                        ) : (
                          <Import className="w-3.5 h-3.5 mr-1" />
                        )}
                        {isImported ? "Imported" : "Import"}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      )}

      {allEmails.length === 0 && (
        <Card>
          <CardContent className="p-8 text-center">
            <Mail className="w-10 h-10 mx-auto text-muted-foreground/40 mb-3" />
            <p className="text-sm font-medium">No emails scanned yet</p>
            <p className="text-xs text-muted-foreground mt-1 max-w-xs mx-auto">
              {isConnected
                ? 'Click "Scan Emails" above to search your inbox for subscription receipts'
                : "Connect your email account above to start detecting subscriptions from your receipts"}
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
