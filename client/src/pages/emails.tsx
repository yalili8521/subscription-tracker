import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { ParsedEmail } from "@shared/schema";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import {
  Mail,
  MailOpen,
  Import,
  CheckCircle2,
  ShieldCheck,
  ArrowRight,
} from "lucide-react";

export default function EmailsPage() {
  const { toast } = useToast();

  const { data: emails, isLoading } = useQuery<ParsedEmail[]>({
    queryKey: ["/api/emails"],
  });

  const importMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest("POST", `/api/emails/${id}/import`),
    onSuccess: () => {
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

  if (isLoading) {
    return (
      <div className="p-6 space-y-4">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-20 rounded-lg" />
        ))}
      </div>
    );
  }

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
            <div className="w-9 h-9 rounded-md bg-primary/10 flex items-center justify-center">
              <ShieldCheck className="w-4 h-4 text-primary" />
            </div>
            <div className="flex-1">
              <p className="text-sm font-medium">Email connection</p>
              <p className="text-xs text-muted-foreground">
                Connect your email to automatically detect subscription receipts
              </p>
            </div>
            <Button variant="secondary" size="sm" data-testid="connect-email-btn">
              <Mail className="w-3.5 h-3.5 mr-1.5" />
              Connect Gmail
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Info banner */}
      <div className="bg-accent/50 border border-border rounded-lg p-4 mb-6">
        <div className="flex items-start gap-3">
          <MailOpen className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-medium">How it works</p>
            <p className="text-xs text-muted-foreground mt-1 max-w-lg">
              After connecting your email, the app scans for billing receipts and payment
              confirmations. It detects the service name, amount, and billing cycle.
              You can then import detected subscriptions with one click.
            </p>
          </div>
        </div>
      </div>

      {/* Detected subscriptions */}
      {pendingEmails.length > 0 && (
        <div className="mb-6">
          <h2 className="text-sm font-medium text-muted-foreground mb-3">
            Detected from emails ({pendingEmails.length})
          </h2>
          <div className="space-y-2">
            {pendingEmails.map((email) => (
              <Card key={email.id} data-testid={`email-card-${email.id}`}>
                <CardContent className="p-3 flex items-center gap-3">
                  <div className="w-9 h-9 rounded-md bg-chart-4/10 flex items-center justify-center shrink-0">
                    <Mail className="w-4 h-4 text-chart-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">
                      {email.detectedService || "Unknown"}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {email.subject}
                    </p>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-xs text-muted-foreground">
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
                  <div className="text-right shrink-0 flex items-center gap-3">
                    <div>
                      {email.detectedAmount != null && (
                        <p className="text-sm font-semibold tabular-nums">
                          ${email.detectedAmount.toFixed(2)}
                        </p>
                      )}
                      {email.detectedCycle && (
                        <Badge variant="secondary" className="text-xs">
                          {email.detectedCycle}
                        </Badge>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => importMutation.mutate(email.id)}
                      disabled={importMutation.isPending}
                      data-testid={`import-email-${email.id}`}
                    >
                      <Import className="w-3.5 h-3.5 mr-1" />
                      Import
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
                  <div className="w-9 h-9 rounded-md bg-muted flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-4 h-4 text-muted-foreground" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">
                      {email.detectedService || "Unknown"}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {email.subject}
                    </p>
                  </div>
                  <Badge variant="secondary" className="text-xs shrink-0">
                    Imported
                  </Badge>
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
              Connect your email account above to start detecting subscriptions
              from your receipts
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
