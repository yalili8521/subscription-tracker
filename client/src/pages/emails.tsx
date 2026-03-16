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
    mutationFn: () => apiRequest("POST", "/api/gmail?action=disconnect"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/gmail?action=status"] });
      toast({ title: "Gmail disconnected" });
    },
  });

  const resetMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest("POST", `/api/emails?action=reset&id=${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/emails"] });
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
  const pendingEmails = emails?.filter((e) => e.imported === 0) || [];
  const importedEmails = emails?.filter((e) => e.imported === 1) || [];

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

      {/* Connection status */}
      <Card className="mb-6">
        <CardContent className="p-4">
          <div className="flex items-center gap-3">
            <div className={`w-9 h-9 rounded-md flex items-center justify-center ${isConnected ? "bg-green-500/10" : "bg-primary/10"}`}>
              <ShieldCheck className={`w-4 h-4 ${isConnected ? "text-green-600" : "text-primary"}`} />
            </div>
            <div className="flex-1">
              <p className="text-sm font-medium">
                {isConnected ? "Gmail connected" : "Email connection"}
              </p>
              <p className="text-xs text-muted-foreground">
                {isConnected
                  ? gmailStatus?.email
                  : "Connect your email to automatically detect subscription receipts"}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {isConnected ? (
                <>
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
                    {scanMutation.isPending ? "Scanning..." : "Scan Emails"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => disconnectMutation.mutate()}
                    disabled={disconnectMutation.isPending}
                    className="text-muted-foreground"
                  >
                    <Unplug className="w-3.5 h-3.5" />
                  </Button>
                </>
              ) : (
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
                  Connect Gmail
                </Button>
              )}
            </div>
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
      {pendingEmails.length > 0 && (
        <div className="mb-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-muted-foreground">
              Detected from emails ({pendingEmails.length})
            </h2>
            <div className="flex items-center gap-2">
              <button
                className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                onClick={() => {
                  if (selectedIds.size === pendingEmails.length) {
                    setSelectedIds(new Set());
                  } else {
                    setSelectedIds(new Set(pendingEmails.map((e) => e.id)));
                  }
                }}
              >
                {selectedIds.size === pendingEmails.length ? "Deselect all" : "Select all"}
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
          </div>
          <div className="space-y-2">
            {pendingEmails.map((email) => (
              <Card key={email.id} data-testid={`email-card-${email.id}`}>
                <CardContent className="p-3 flex items-center gap-3">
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
                  <a
                    href={email.gmailMessageId ? `https://mail.google.com/mail/u/0/#all/${email.gmailMessageId}` : undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`flex items-center gap-3 flex-1 min-w-0 ${email.gmailMessageId ? "cursor-pointer" : ""}`}
                    onClick={(e) => { if (!email.gmailMessageId) e.preventDefault(); }}
                  >
                    <div className="w-9 h-9 rounded-md bg-chart-4/10 flex items-center justify-center shrink-0">
                      <Mail className="w-4 h-4 text-chart-4" />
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
                      variant={justImported.has(email.id) ? "outline" : "secondary"}
                      onClick={() => importMutation.mutate(email.id)}
                      disabled={importMutation.isPending || justImported.has(email.id)}
                      data-testid={`import-email-${email.id}`}
                    >
                      {justImported.has(email.id) ? (
                        <CheckCircle2 className="w-3.5 h-3.5 mr-1 text-green-600" />
                      ) : (
                        <Import className="w-3.5 h-3.5 mr-1" />
                      )}
                      {justImported.has(email.id) ? "Imported" : "Import"}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}

      {/* Already imported */}
      {importedEmails.length > 0 && (
        <div>
          <h2 className="text-sm font-medium text-muted-foreground mb-3">
            Already imported ({importedEmails.length})
          </h2>
          <div className="space-y-2">
            {importedEmails.map((email) => (
              <Card
                key={email.id}
                className="opacity-60"
                data-testid={`imported-email-${email.id}`}
              >
                <CardContent className="p-3 flex items-center gap-3">
                  <a
                    href={email.gmailMessageId ? `https://mail.google.com/mail/u/0/#all/${email.gmailMessageId}` : undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`flex items-center gap-3 flex-1 min-w-0 ${email.gmailMessageId ? "cursor-pointer" : ""}`}
                    onClick={(e) => { if (!email.gmailMessageId) e.preventDefault(); }}
                  >
                    <div className="w-9 h-9 rounded-md bg-muted flex items-center justify-center shrink-0">
                      <CheckCircle2 className="w-4 h-4 text-muted-foreground" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate hover:underline">
                        {email.detectedService || "Unknown"}
                      </p>
                      <p className="text-xs text-muted-foreground truncate">
                        {email.subject}
                      </p>
                    </div>
                  </a>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-xs text-muted-foreground shrink-0"
                    onClick={() => resetMutation.mutate(email.id)}
                    disabled={resetMutation.isPending}
                  >
                    Undo import
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}

      {pendingEmails.length === 0 && importedEmails.length === 0 && (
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
