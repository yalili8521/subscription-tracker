import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { Subscription } from "@shared/schema";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import {
  Plus,
  DollarSign,
  CreditCard,
  TrendingUp,
  AlertCircle,
  Trash2,
  Pencil,
  Tv,
  Music,
  Palette,
  Dumbbell,
  Cloud,
  Shield,
  Bot,
  Home,
  Play,
  Mail as MailIcon,
  CreditCard as CreditCardIcon,
  BookOpen,
  Gamepad2,
  Heart,
  Utensils,
  Smartphone,
} from "lucide-react";
import { useState } from "react";
import { EditSubscriptionDialog } from "@/components/edit-subscription-dialog";
import { AddSubscriptionSheet } from "@/components/add-subscription-sheet";
import { format, differenceInDays, parseISO } from "date-fns";

const iconMap: Record<string, React.ElementType> = {
  tv: Tv,
  music: Music,
  palette: Palette,
  dumbbell: Dumbbell,
  cloud: Cloud,
  shield: Shield,
  bot: Bot,
  home: Home,
  play: Play,
  mail: MailIcon,
  "credit-card": CreditCardIcon,
  "book-open": BookOpen,
  "gamepad-2": Gamepad2,
  heart: Heart,
  utensils: Utensils,
  smartphone: Smartphone,
};

const categoryColors: Record<string, string> = {
  streaming: "bg-chart-1/10 text-chart-1",
  software: "bg-chart-5/10 text-chart-5",
  utilities: "bg-chart-2/10 text-chart-2",
  insurance: "bg-chart-1/10 text-chart-1",
  gym: "bg-chart-3/10 text-chart-3",
};

function getMonthlyEquivalent(amount: number, cycle: string): number {
  switch (cycle) {
    case "weekly":
      return amount * 4.33;
    case "monthly":
      return amount;
    case "quarterly":
      return amount / 3;
    case "yearly":
      return amount / 12;
    default:
      return amount;
  }
}

export default function Dashboard() {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<Subscription | null>(null);
  const { toast } = useToast();

  const { data: subscriptions, isLoading } = useQuery<Subscription[]>({
    queryKey: ["/api/subscriptions"],
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/subscriptions?id=${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/subscriptions"] });
      toast({ title: "Subscription deleted" });
    },
  });

  if (isLoading) {
    return (
      <div className="p-6 space-y-6">
        <div className="grid grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 rounded-lg" />
          ))}
        </div>
        <Skeleton className="h-96 rounded-lg" />
      </div>
    );
  }

  const activeSubs = subscriptions?.filter((s) => s.status === "active") || [];
  const totalMonthly = activeSubs.reduce(
    (sum, s) => sum + getMonthlyEquivalent(s.amount, s.billingCycle),
    0
  );
  const totalYearly = totalMonthly * 12;

  const upcoming = [...(subscriptions || [])]
    .filter((s) => s.status === "active")
    .sort(
      (a, b) =>
        new Date(a.nextPaymentDate).getTime() -
        new Date(b.nextPaymentDate).getTime()
    )
    .slice(0, 5);

  const nextPayment = upcoming[0];
  const daysUntilNext = nextPayment
    ? differenceInDays(parseISO(nextPayment.nextPaymentDate), new Date())
    : 0;

  return (
    <div className="p-6 space-y-6 max-w-5xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight" data-testid="page-title">
            Subscriptions
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Track and manage all your recurring payments
          </p>
        </div>
        <Button onClick={() => setSheetOpen(true)} data-testid="add-subscription-btn">
          <Plus className="w-4 h-4 mr-1.5" />
          Add
        </Button>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-md bg-primary/10 flex items-center justify-center">
                <DollarSign className="w-4 h-4 text-primary" />
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Monthly cost</p>
                <p className="text-lg font-semibold tabular-nums" data-testid="monthly-cost">
                  ${totalMonthly.toFixed(2)}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-md bg-chart-3/10 flex items-center justify-center">
                <TrendingUp className="w-4 h-4 text-chart-3" />
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Yearly cost</p>
                <p className="text-lg font-semibold tabular-nums" data-testid="yearly-cost">
                  ${totalYearly.toFixed(2)}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-md bg-chart-2/10 flex items-center justify-center">
                <CreditCard className="w-4 h-4 text-chart-2" />
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Active subs</p>
                <p className="text-lg font-semibold tabular-nums" data-testid="active-count">
                  {activeSubs.length}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Upcoming payments */}
      {nextPayment && (
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-md bg-chart-4/10 flex items-center justify-center">
                <AlertCircle className="w-4 h-4 text-chart-4" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs text-muted-foreground">Next payment</p>
                <p className="text-sm font-medium">
                  {nextPayment.name} &middot; ${nextPayment.amount.toFixed(2)}
                </p>
              </div>
              <Badge variant="secondary" className="text-xs shrink-0">
                {daysUntilNext <= 0
                  ? "Today"
                  : daysUntilNext === 1
                    ? "Tomorrow"
                    : `In ${daysUntilNext} days`}
              </Badge>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Subscription list */}
      <div>
        <h2 className="text-sm font-medium text-muted-foreground mb-3">
          All subscriptions
        </h2>
        <div className="space-y-2">
          {subscriptions?.length === 0 && (
            <Card>
              <CardContent className="p-8 text-center">
                <CreditCard className="w-10 h-10 mx-auto text-muted-foreground/40 mb-3" />
                <p className="text-sm font-medium">No subscriptions yet</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Add your first subscription to start tracking
                </p>
                <Button
                  size="sm"
                  className="mt-4"
                  onClick={() => setSheetOpen(true)}
>
                  <Plus className="w-3.5 h-3.5 mr-1" />
                  Add subscription
                </Button>
              </CardContent>
            </Card>
          )}

          {subscriptions?.map((sub) => {
            const IconComponent = iconMap[sub.icon] || CreditCardIcon;
            const categoryClass =
              categoryColors[sub.category] || "bg-muted text-muted-foreground";

            return (
              <Card key={sub.id} data-testid={`subscription-card-${sub.id}`}>
                <CardContent className="p-3 flex items-center gap-3">
                  <div
                    className="w-9 h-9 rounded-md flex items-center justify-center shrink-0"
                    style={{ backgroundColor: sub.color + "1A" }}
                  >
                    <IconComponent
                      className="w-4 h-4"
                      style={{ color: sub.color }}
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium truncate">{sub.name}</p>
                      {sub.status === "paused" && (
                        <Badge variant="secondary" className="text-xs">
                          Paused
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className={`text-xs px-1.5 py-0.5 rounded ${categoryClass}`}>
                        {sub.category}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {sub.billingCycle}
                      </span>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold tabular-nums">
                      ${sub.amount.toFixed(2)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {format(parseISO(sub.nextPaymentDate), "MMM d")}
                    </p>
                  </div>
                  <div className="flex items-center shrink-0">
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => setEditingSub(sub)}
                      data-testid={`edit-subscription-${sub.id}`}
                      className="text-muted-foreground"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => deleteMutation.mutate(sub.id)}
                      data-testid={`delete-subscription-${sub.id}`}
                      className="text-muted-foreground"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>

      <EditSubscriptionDialog
        subscription={editingSub}
        open={!!editingSub}
        onOpenChange={(open) => { if (!open) setEditingSub(null); }}
      />
      <AddSubscriptionSheet open={sheetOpen} onOpenChange={setSheetOpen} />
    </div>
  );
}
