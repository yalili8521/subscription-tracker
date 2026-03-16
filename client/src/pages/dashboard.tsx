import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { getGmailUrl } from "@/lib/utils";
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
import { useState, useMemo } from "react";
import { EditSubscriptionDialog } from "@/components/edit-subscription-dialog";
import { AddSubscriptionSheet } from "@/components/add-subscription-sheet";
import {
  format,
  differenceInDays,
  parseISO,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  getDay,
  addMonths,
  subMonths,
  isToday,
} from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";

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

  const [calMonth, setCalMonth] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const subscriptionsByDate = useMemo(() => {
    if (!subscriptions) return new Map<string, Subscription[]>();
    const map = new Map<string, Subscription[]>();
    const monthStart = startOfMonth(calMonth);
    const monthEnd = endOfMonth(calMonth);
    for (const sub of subscriptions) {
      if (sub.status !== "active") continue;
      const payDate = parseISO(sub.nextPaymentDate);
      const dayOfMonth = payDate.getDate();
      if (payDate >= monthStart && payDate <= monthEnd) {
        const key = format(payDate, "yyyy-MM-dd");
        if (!map.has(key)) map.set(key, []);
        map.get(key)!.push(sub);
      } else if (sub.billingCycle === "monthly") {
        const projectedDate = new Date(calMonth.getFullYear(), calMonth.getMonth(), Math.min(dayOfMonth, endOfMonth(calMonth).getDate()));
        if (projectedDate >= monthStart && projectedDate <= monthEnd) {
          const key = format(projectedDate, "yyyy-MM-dd");
          if (!map.has(key)) map.set(key, []);
          map.get(key)!.push(sub);
        }
      } else if (sub.billingCycle === "weekly") {
        const days = eachDayOfInterval({ start: monthStart, end: monthEnd });
        for (const day of days) {
          if (getDay(day) === getDay(payDate)) {
            const key = format(day, "yyyy-MM-dd");
            if (!map.has(key)) map.set(key, []);
            map.get(key)!.push(sub);
          }
        }
      }
    }
    return map;
  }, [subscriptions, calMonth]);

  const calDays = useMemo(() => {
    const monthStart = startOfMonth(calMonth);
    const monthEnd = endOfMonth(calMonth);
    const allDays = eachDayOfInterval({ start: monthStart, end: monthEnd });
    const startDayOfWeek = getDay(monthStart);
    const padded: (Date | null)[] = [];
    for (let i = 0; i < startDayOfWeek; i++) padded.push(null);
    padded.push(...allDays);
    return padded;
  }, [calMonth]);

  const selectedSubs = selectedDate ? subscriptionsByDate.get(selectedDate) || [] : [];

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

      {/* Calendar + Subscription list side by side */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_1fr] gap-6">
        {/* Payment Calendar */}
        <div className="space-y-4">
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between mb-4">
                <Button size="icon" variant="ghost" onClick={() => setCalMonth((m) => subMonths(m, 1))}>
                  <ChevronLeft className="w-4 h-4" />
                </Button>
                <h3 className="text-sm font-semibold">{format(calMonth, "MMMM yyyy")}</h3>
                <Button size="icon" variant="ghost" onClick={() => setCalMonth((m) => addMonths(m, 1))}>
                  <ChevronRight className="w-4 h-4" />
                </Button>
              </div>
              <div className="grid grid-cols-7 mb-1">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                  <div key={d} className="text-center text-xs text-muted-foreground py-2 font-medium">{d}</div>
                ))}
              </div>
              <div className="grid grid-cols-7">
                {calDays.map((day, i) => {
                  if (!day) return <div key={`empty-${i}`} className="aspect-square" />;
                  const dateKey = format(day, "yyyy-MM-dd");
                  const daySubs = subscriptionsByDate.get(dateKey) || [];
                  const hasSubs = daySubs.length > 0;
                  const isSelected = selectedDate === dateKey;
                  const today = isToday(day);
                  return (
                    <button
                      key={dateKey}
                      onClick={() => setSelectedDate(isSelected ? null : dateKey)}
                      className={`aspect-square flex flex-col items-center justify-center rounded-md text-sm relative transition-colors ${
                        isSelected ? "bg-primary text-primary-foreground"
                          : today ? "bg-accent font-medium"
                          : "hover:bg-accent/50"
                      }`}
                    >
                      <span className={today && !isSelected ? "font-semibold" : ""}>{format(day, "d")}</span>
                      {hasSubs && (
                        <div className="flex gap-0.5 mt-0.5">
                          {daySubs.slice(0, 3).map((s, idx) => (
                            <span key={idx} className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: isSelected ? "white" : s.color }} />
                          ))}
                          {daySubs.length > 3 && <span className="text-[9px] text-muted-foreground leading-none">+{daySubs.length - 3}</span>}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          {selectedDate && selectedSubs.length > 0 && (
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground mb-3">{format(parseISO(selectedDate), "EEEE, MMMM d")}</p>
                <div className="space-y-3">
                  {selectedSubs.map((sub) => (
                    <div key={sub.id} className="flex items-center gap-2.5">
                      <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: sub.color }} />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{sub.name}</p>
                        <p className="text-xs text-muted-foreground">{sub.billingCycle}</p>
                      </div>
                      <p className="text-sm font-semibold tabular-nums shrink-0">${sub.amount.toFixed(2)}</p>
                    </div>
                  ))}
                  <div className="pt-2 border-t border-border flex justify-between items-center">
                    <p className="text-xs text-muted-foreground">Total</p>
                    <p className="text-sm font-semibold tabular-nums">${selectedSubs.reduce((sum, s) => sum + s.amount, 0).toFixed(2)}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}
        </div>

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
                      {sub.sourceEmailSubject && (
                        <a
                          href={getGmailUrl(sub.sourceEmailSubject) || sub.sourceEmailUrl || undefined}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-1.5 mt-1 text-xs text-muted-foreground hover:text-foreground transition-colors truncate"
                        >
                          <MailIcon className="w-3 h-3 shrink-0" />
                          <span className="truncate">{sub.sourceEmailSubject}</span>
                          {sub.sourceEmailDate && <span className="shrink-0">· {sub.sourceEmailDate}</span>}
                        </a>
                      )}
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
                      {(sub.sourceEmailSubject || sub.sourceEmailUrl) && (
                        <a href={getGmailUrl(sub.sourceEmailSubject) || sub.sourceEmailUrl || undefined} target="_blank" rel="noopener noreferrer">
                          <Button size="icon" variant="ghost" className="text-muted-foreground" title="View source email">
                            <MailIcon className="w-3.5 h-3.5" />
                          </Button>
                        </a>
                      )}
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
