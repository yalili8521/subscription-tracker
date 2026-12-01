import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { useRef, useState } from "react";
import { Bot, Copy, KeyRound, Loader2, ShieldCheck, Trash2 } from "lucide-react";

type Scope = "read" | "propose";

interface ApiToken {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: Scope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const SCOPE_HELP: Record<Scope, string> = {
  read: "See subscriptions, proposals, the spending summary and the audit trail",
  propose: "Add proposals to your review queue (you still approve each one)",
};

/**
 * Copies text and reports whether it worked. The async clipboard API is refused in some contexts (embedded browsers,
 * a page that is not focused, a denied permission), so a refused call falls back to the older selection-based copy.
 */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function day(iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString() : "never";
}

export default function AgentsPage() {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Record<Scope, boolean>>({ read: true, propose: true });
  const [fresh, setFresh] = useState<{ token: string; name: string } | null>(null);
  const endpoint = `${window.location.origin}/api/mcp`;

  const { data: tokens, isLoading } = useQuery<ApiToken[]>({ queryKey: ["/api/tokens"] });

  const create = useMutation({
    mutationFn: async () => {
      const chosen = (Object.keys(scopes) as Scope[]).filter((s) => scopes[s]);
      const res = await apiRequest("POST", "/api/tokens", { name, scopes: chosen });
      return (await res.json()) as { token: string; record: ApiToken };
    },
    onSuccess: (data) => {
      setFresh({ token: data.token, name: data.record.name });
      setName("");
      queryClient.invalidateQueries({ queryKey: ["/api/tokens"] });
    },
    onError: (err: Error) => toast({ title: "Could not create the token", description: err.message, variant: "destructive" }),
  });

  const revoke = useMutation({
    mutationFn: async (id: string) => { await apiRequest("DELETE", `/api/tokens?id=${id}`); },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tokens"] });
      toast({ title: "Token revoked", description: "Any agent using it is cut off now." });
    },
    onError: (err: Error) => toast({ title: "Could not revoke the token", description: err.message, variant: "destructive" }),
  });

  const tokenRef = useRef<HTMLElement>(null);
  const commandRef = useRef<HTMLElement>(null);

  // Always says what happened. If the browser refuses both ways of copying, the text is selected so Ctrl+C works.
  const copy = async (text: string, what: string, el: HTMLElement | null) => {
    if (await copyText(text)) {
      toast({ title: `${what} copied` });
      return;
    }
    if (el) window.getSelection()?.selectAllChildren(el);
    toast({ title: "The browser blocked copying", description: `The ${what.toLowerCase()} is selected. Press Ctrl+C (Cmd+C on a Mac).`, variant: "destructive" });
  };

  const active = (tokens ?? []).filter((t) => !t.revokedAt);
  const revoked = (tokens ?? []).filter((t) => t.revokedAt);
  const command = fresh ? `claude mcp add --transport http subscription-tracker ${endpoint} --header "Authorization: Bearer ${fresh.token}"` : "";

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-3xl mx-auto">
      <div>
        <h1 className="text-lg font-semibold flex items-center gap-2"><Bot className="w-5 h-5" /> Agent Access</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Let an AI agent (Claude Code, Codex or any MCP client) read your subscriptions and suggest new ones.
          An agent can only add proposals to your Review Queue. It cannot approve, edit, reject or delete anything.
        </p>
      </div>

      <Card>
        <CardContent className="p-4 space-y-3">
          <p className="text-sm font-medium flex items-center gap-2"><KeyRound className="w-4 h-4" /> New access token</p>
          <div className="space-y-1.5">
            <Label htmlFor="token-name">Name</Label>
            <Input id="token-name" data-testid="token-name" placeholder="Claude Code on my laptop" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-2">
            {(Object.keys(SCOPE_HELP) as Scope[]).map((s) => (
              <label key={s} className="flex items-start gap-2 text-sm cursor-pointer">
                <Checkbox data-testid={`scope-${s}`} checked={scopes[s]} onCheckedChange={(v) => setScopes((prev) => ({ ...prev, [s]: v === true }))} className="mt-0.5" />
                <span><span className="font-medium">{s}</span> <span className="text-muted-foreground">· {SCOPE_HELP[s]}</span></span>
              </label>
            ))}
          </div>
          <Button data-testid="create-token" disabled={!name.trim() || (!scopes.read && !scopes.propose) || create.isPending} onClick={() => create.mutate()}>
            {create.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />} Create token
          </Button>
        </CardContent>
      </Card>

      {fresh && (
        <Card className="border-green-500/40" data-testid="fresh-token">
          <CardContent className="p-4 space-y-3">
            <p className="text-sm font-medium flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-green-600" /> Token for "{fresh.name}"</p>
            <p className="text-xs text-muted-foreground">Copy it now. It is stored only as a hash and cannot be shown again.</p>
            <div className="flex gap-2">
              <code ref={tokenRef} data-testid="token-value" title="Click to select" className="flex-1 text-xs bg-muted rounded px-2 py-2 break-all select-all cursor-text">{fresh.token}</code>
              <Button variant="outline" size="sm" aria-label="Copy token" data-testid="copy-token" onClick={() => copy(fresh.token, "Token", tokenRef.current)}><Copy className="w-3.5 h-3.5" /></Button>
            </div>
            <p className="text-xs text-muted-foreground">Add the server to Claude Code:</p>
            <div className="flex gap-2">
              <code ref={commandRef} data-testid="command-value" title="Click to select" className="flex-1 text-xs bg-muted rounded px-2 py-2 break-all select-all cursor-text">{command}</code>
              <Button variant="outline" size="sm" aria-label="Copy command" data-testid="copy-command" onClick={() => copy(command, "Command", commandRef.current)}><Copy className="w-3.5 h-3.5" /></Button>
            </div>
            <p className="text-xs text-muted-foreground">Other MCP clients: Streamable HTTP endpoint <code>{endpoint}</code> with the header <code>Authorization: Bearer &lt;token&gt;</code>.</p>
            <Button variant="ghost" size="sm" onClick={() => setFresh(null)}>Done, I saved it</Button>
          </CardContent>
        </Card>
      )}

      <div className="space-y-2">
        <p className="text-sm font-medium">Active tokens</p>
        {isLoading && <Skeleton className="h-16 w-full" />}
        {!isLoading && active.length === 0 && <p className="text-sm text-muted-foreground">None. No agent has access.</p>}
        {active.map((t) => (
          <Card key={t.id} data-testid={`token-${t.id}`}>
            <CardContent className="p-3 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{t.name}</p>
                <p className="text-xs text-muted-foreground"><code>{t.tokenPrefix}…</code> · created {day(t.createdAt)} · last used {day(t.lastUsedAt)}</p>
              </div>
              {t.scopes.map((s) => <Badge key={s} variant="secondary" className="text-xs">{s}</Badge>)}
              <Button variant="outline" size="sm" disabled={revoke.isPending} onClick={() => { if (window.confirm(`Revoke "${t.name}"? This cannot be undone.`)) revoke.mutate(t.id); }}>
                <Trash2 className="w-3.5 h-3.5 mr-1" /> Revoke
              </Button>
            </CardContent>
          </Card>
        ))}
        {revoked.length > 0 && <p className="text-xs text-muted-foreground pt-2">{revoked.length} revoked token{revoked.length === 1 ? "" : "s"} kept for the record: {revoked.map((t) => t.name).join(", ")}</p>}
      </div>
    </div>
  );
}
