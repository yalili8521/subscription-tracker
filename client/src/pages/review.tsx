import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import type { Proposal, Verdict } from "@shared/schema";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { getGmailUrl } from "@/lib/utils";
import { useState } from "react";
import { Link } from "wouter";
import { Check, Pencil, X, ShieldAlert, ShieldCheck, ChevronDown, Mail, Bot, Loader2, ClipboardList } from "lucide-react";

type Decision = "approve" | "edit" | "reject";

interface Edits {
  name: string;
  amount: string;
  currency: string;
  billingCycle: string;
  nextPaymentDate: string;
  category: string;
}

const CYCLES = ["weekly", "monthly", "quarterly", "yearly"];
const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "JPY", "CNY", "INR", "CHF"];
const CATEGORIES = ["streaming", "software", "utilities", "insurance", "gym", "food", "transportation", "education", "gaming", "health", "other"];

async function decide(id: string, body: { decision: Decision; reason: string; edits?: Record<string, unknown> }) {
  const res = await fetch(`/api/proposals?action=decide&id=${id}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const verdict: Verdict | undefined = data.verdict;
    const detail = verdict ? verdict.results.filter((r) => !r.ok).map((r) => `${r.rule}: ${r.detail}`).join("; ") : data.message || res.statusText;
    throw new Error(detail);
  }
  return data as { status: string };
}

function money(amount: number | null, currency: string | null) {
  if (amount == null) return "—";
  const code = currency || "USD";
  return code === "USD" ? `$${amount.toFixed(2)}` : `${code} ${amount.toFixed(2)}`;
}

function VerdictBadges({ verdict }: { verdict: Verdict | null }) {
  if (!verdict) return null;
  const failed = verdict.results.filter((r) => !r.ok);
  if (failed.length === 0) {
    return (
      <Badge variant="outline" className="text-xs gap-1 text-green-700 dark:text-green-400 border-green-500/40">
        <ShieldCheck className="w-3 h-3" /> {verdict.results.length} guardrails passed
      </Badge>
    );
  }
  return (
    <div className="flex flex-wrap gap-1">
      {failed.map((r) => (
        <Badge key={r.rule} variant="outline" className="text-xs gap-1 text-red-700 dark:text-red-400 border-red-500/40" title={r.detail}>
          <ShieldAlert className="w-3 h-3" /> {r.rule}: {r.detail}
        </Badge>
      ))}
    </div>
  );
}

function Evidence({ p }: { p: Proposal }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors">
          <ChevronDown className={`w-3 h-3 transition-transform ${open ? "rotate-180" : ""}`} />
          {p.origin === "agent" ? "What the agent said" : "What the model saw"} ({p.redactedSnippet.length} redacted lines) · {p.model} · prompt {p.promptVersion}
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <pre className="mt-2 p-3 rounded-md bg-muted text-xs whitespace-pre-wrap break-words font-mono leading-relaxed" data-testid={`evidence-${p.id}`}>
          {p.redactedSnippet.join("\n")}
        </pre>
        <p className="mt-1 text-[11px] text-muted-foreground">
          Email bodies are redacted before they leave the server; this is the full input the model received. Request {p.requestId.slice(0, 8)}.
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}

function DecisionDialog({ proposal, decision, onClose }: { proposal: Proposal | null; decision: Decision | null; onClose: () => void }) {
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const [edits, setEdits] = useState<Edits | null>(null);
  const open = !!proposal && !!decision;

  const form: Edits = edits ?? {
    name: proposal?.proposed.name ?? "",
    amount: proposal?.proposed.amount?.toString() ?? "",
    currency: proposal?.proposed.currency ?? "USD",
    billingCycle: proposal?.proposed.billingCycle ?? "",
    nextPaymentDate: proposal?.proposed.nextPaymentDate ?? "",
    category: proposal?.proposed.category ?? "software",
  };
  const set = (k: keyof Edits, v: string) => setEdits({ ...form, [k]: v });

  const mutation = useMutation({
    mutationFn: () => {
      if (!proposal || !decision) throw new Error("nothing to decide");
      const body: { decision: Decision; reason: string; edits?: Record<string, unknown> } = { decision, reason: reason.trim() };
      if (decision === "edit") {
        const changed: Record<string, unknown> = {};
        const amount = parseFloat(form.amount);
        if (form.name !== proposal.proposed.name) changed.name = form.name;
        if (!Number.isNaN(amount) && amount !== proposal.proposed.amount) changed.amount = amount;
        if (form.currency !== proposal.proposed.currency) changed.currency = form.currency;
        if (form.billingCycle !== proposal.proposed.billingCycle) changed.billingCycle = form.billingCycle;
        if (form.nextPaymentDate !== proposal.proposed.nextPaymentDate) changed.nextPaymentDate = form.nextPaymentDate;
        if (form.category !== proposal.proposed.category) changed.category = form.category;
        body.edits = changed;
      }
      return decide(proposal.id, body);
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/proposals"] });
      queryClient.invalidateQueries({ queryKey: ["/api/subscriptions"] });
      toast({ title: data.status === "approved" ? "Subscription created" : "Proposal rejected" });
      close();
    },
    onError: (err: Error) => toast({ title: "Blocked", description: err.message, variant: "destructive" }),
  });

  function close() {
    setReason("");
    setEdits(null);
    onClose();
  }

  const title = decision === "approve" ? "Approve proposal" : decision === "edit" ? "Edit and approve" : "Reject proposal";
  const reasonOk = reason.trim().length >= 3;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base">{title}</DialogTitle>
          <DialogDescription>
            {decision === "reject" ? "Nothing will be written. The decision and your reason are kept in the audit log." : "The guardrails run once more on the final values before anything is written."}
          </DialogDescription>
        </DialogHeader>

        {decision === "edit" && (
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 space-y-1">
              <Label>Name</Label>
              <Input value={form.name} onChange={(e) => set("name", e.target.value)} data-testid="edit-name" />
            </div>
            <div className="space-y-1">
              <Label>Amount</Label>
              <Input type="number" step="0.01" value={form.amount} onChange={(e) => set("amount", e.target.value)} data-testid="edit-amount" />
            </div>
            <div className="space-y-1">
              <Label>Currency</Label>
              <Select value={form.currency} onValueChange={(v) => set("currency", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Billing cycle</Label>
              <Select value={form.billingCycle} onValueChange={(v) => set("billingCycle", v)}>
                <SelectTrigger data-testid="edit-cycle"><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>{CYCLES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Next payment</Label>
              <Input type="date" value={form.nextPaymentDate} onChange={(e) => set("nextPaymentDate", e.target.value)} />
            </div>
            <div className="col-span-2 space-y-1">
              <Label>Category</Label>
              <Select value={form.category} onValueChange={(v) => set("category", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
        )}

        <div className="space-y-1">
          <Label htmlFor="reason">Reason <span className="text-muted-foreground">(required)</span></Label>
          <Textarea id="reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3}
            placeholder={decision === "reject" ? "e.g. One-time purchase, not a subscription" : "e.g. Matches the charge on my card statement"} data-testid="decision-reason" />
          {!reasonOk && reason.length > 0 && <p className="text-xs text-destructive">At least 3 characters.</p>}
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close} disabled={mutation.isPending}>Cancel</Button>
          <Button onClick={() => mutation.mutate()} disabled={!reasonOk || mutation.isPending}
            variant={decision === "reject" ? "destructive" : "default"} data-testid="decision-submit">
            {mutation.isPending && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
            {decision === "approve" ? "Approve" : decision === "edit" ? "Save and approve" : "Reject"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ProposalCard({ p, onDecide }: { p: Proposal; onDecide: (p: Proposal, d: Decision) => void }) {
  const blocked = p.status === "blocked";
  const fixable = !blocked && p.guardrailVerdict && !p.guardrailVerdict.ok;
  return (
    <Card data-testid={`proposal-card-${p.id}`} className={blocked ? "border-red-500/30" : ""}>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-start gap-3">
          <div className={`w-9 h-9 rounded-md flex items-center justify-center shrink-0 ${blocked ? "bg-red-500/10" : "bg-chart-4/10"}`}>
            {p.origin === "agent"
              ? <Bot className={`w-4 h-4 ${blocked ? "text-red-600" : "text-chart-4"}`} />
              : <Mail className={`w-4 h-4 ${blocked ? "text-red-600" : "text-chart-4"}`} />}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-sm font-medium truncate">{p.proposed.name}</p>
              <Badge variant="secondary" className="text-xs">{p.proposed.billingCycle ?? "cycle unknown"}</Badge>
              {p.origin === "agent" && <Badge variant="outline" className="text-xs" title="Suggested by an AI agent through the MCP endpoint, not read from an email">Proposed by agent</Badge>}
              {p.confidence != null && (
                <Badge variant="outline" className="text-xs tabular-nums" title="The model's own confidence in its answer">
                  {Math.round(p.confidence * 100)}% confident
                </Badge>
              )}
              {blocked && <Badge variant="destructive" className="text-xs">Blocked</Badge>}
            </div>
            {p.origin === "agent" ? (
              <p className="text-xs text-muted-foreground truncate">{p.emailSender} · {p.model} · {p.emailDate}</p>
            ) : (
              <>
                <a href={getGmailUrl(p.emailSubject, p.gmailMessageId)} target="_blank" rel="noopener noreferrer"
                  className="text-xs text-muted-foreground truncate block hover:underline">{p.emailSubject}</a>
                <p className="text-xs text-muted-foreground truncate">{p.emailSender} · {p.emailDate} · {p.gmailAccount}</p>
              </>
            )}
          </div>
          <div className="text-right shrink-0">
            <p className="text-sm font-semibold tabular-nums">{money(p.proposed.amount, p.proposed.currency)}</p>
            <p className="text-[11px] text-muted-foreground">next {p.proposed.nextPaymentDate}</p>
          </div>
        </div>

        <VerdictBadges verdict={p.guardrailVerdict} />
        <Evidence p={p} />

        <div className="flex items-center gap-2 pt-1">
          {!blocked && (
            <Button size="sm" onClick={() => onDecide(p, "approve")} disabled={!!fixable} title={fixable ? "Fix the flagged fields with Edit first" : undefined} data-testid={`approve-${p.id}`}>
              <Check className="w-3.5 h-3.5 mr-1" /> Approve
            </Button>
          )}
          {!blocked && (
            <Button size="sm" variant="secondary" onClick={() => onDecide(p, "edit")} data-testid={`edit-${p.id}`}>
              <Pencil className="w-3.5 h-3.5 mr-1" /> Edit
            </Button>
          )}
          <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => onDecide(p, "reject")} data-testid={`reject-${p.id}`}>
            <X className="w-3.5 h-3.5 mr-1" /> Reject
          </Button>
          {blocked && <span className="text-xs text-muted-foreground">A blocked proposal can only be rejected.</span>}
        </div>
      </CardContent>
    </Card>
  );
}

function DecidedCard({ p }: { p: Proposal }) {
  const d = p.decision;
  return (
    <Card data-testid={`decided-card-${p.id}`}>
      <CardContent className="p-4 space-y-2">
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-sm font-medium truncate">{p.proposed.name}</p>
              <Badge variant={p.status === "approved" ? "default" : "secondary"} className="text-xs">
                {d?.decision === "edit" ? "edited and approved" : p.status}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground truncate">{p.emailSubject} · {p.emailDate}</p>
          </div>
          <p className="text-sm font-semibold tabular-nums shrink-0">{money(p.proposed.amount, p.proposed.currency)}</p>
        </div>
        {d && (
          <p className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Reason:</span> {d.reason} · {new Date(d.createdAt).toLocaleString()}
          </p>
        )}
        <Evidence p={p} />
      </CardContent>
    </Card>
  );
}

export default function ReviewPage() {
  const [active, setActive] = useState<{ p: Proposal; d: Decision } | null>(null);
  const { data: proposals, isLoading } = useQuery<Proposal[]>({ queryKey: ["/api/proposals"] });

  if (isLoading) {
    return (
      <div className="p-6 space-y-4">
        {[1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-lg" />)}
      </div>
    );
  }

  const all = proposals ?? [];
  const open = all.filter((p) => p.status === "pending" || p.status === "blocked");
  const decided = all.filter((p) => p.status === "approved" || p.status === "rejected");

  return (
    <div className="p-6 max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight" data-testid="review-title">Review queue</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Nothing the model found becomes a subscription until you approve it here. Every decision needs a reason and is kept in the audit log.
        </p>
      </div>

      <Tabs defaultValue="open">
        <TabsList>
          <TabsTrigger value="open" data-testid="tab-open">Pending ({open.length})</TabsTrigger>
          <TabsTrigger value="decided" data-testid="tab-decided">Decided ({decided.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="open" className="space-y-3 mt-4">
          {open.length === 0 && (
            <Card>
              <CardContent className="p-8 text-center">
                <ClipboardList className="w-10 h-10 mx-auto text-muted-foreground/40 mb-3" />
                <p className="text-sm font-medium">Nothing to review</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Scan your <Link href="/emails" className="underline">Gmail</Link> to add proposals to this queue.
                </p>
              </CardContent>
            </Card>
          )}
          {open.map((p) => <ProposalCard key={p.id} p={p} onDecide={(p, d) => setActive({ p, d })} />)}
        </TabsContent>

        <TabsContent value="decided" className="space-y-3 mt-4">
          {decided.length === 0 && <p className="text-sm text-muted-foreground">No decisions yet.</p>}
          {decided.map((p) => <DecidedCard key={p.id} p={p} />)}
        </TabsContent>
      </Tabs>

      <DecisionDialog proposal={active?.p ?? null} decision={active?.d ?? null} onClose={() => setActive(null)} />
    </div>
  );
}
