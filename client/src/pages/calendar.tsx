import { useQuery } from "@tanstack/react-query";
import type { Subscription } from "@shared/schema";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState, useMemo } from "react";
import {
  format,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  isSameMonth,
  isSameDay,
  addMonths,
  subMonths,
  getDay,
  parseISO,
  isToday,
} from "date-fns";

export default function CalendarPage() {
  const [currentMonth, setCurrentMonth] = useState(new Date());

  const { data: subscriptions, isLoading } = useQuery<Subscription[]>({
    queryKey: ["/api/subscriptions"],
  });

  // Build a map of dates to subscriptions for the current month view
  const subscriptionsByDate = useMemo(() => {
    if (!subscriptions) return new Map<string, Subscription[]>();

    const map = new Map<string, Subscription[]>();
    const monthStart = startOfMonth(currentMonth);
    const monthEnd = endOfMonth(currentMonth);

    for (const sub of subscriptions) {
      if (sub.status !== "active") continue;

      const payDate = parseISO(sub.nextPaymentDate);

      // Check if this subscription's payment falls in the current month
      // For monthly subs, also project if the day falls in this month
      const dayOfMonth = payDate.getDate();

      // If the actual nextPaymentDate is in this month, show it
      if (payDate >= monthStart && payDate <= monthEnd) {
        const key = format(payDate, "yyyy-MM-dd");
        if (!map.has(key)) map.set(key, []);
        map.get(key)!.push(sub);
      } else if (sub.billingCycle === "monthly") {
        // Project the monthly payment to this month
        const projectedDate = new Date(
          currentMonth.getFullYear(),
          currentMonth.getMonth(),
          Math.min(dayOfMonth, endOfMonth(currentMonth).getDate())
        );
        if (projectedDate >= monthStart && projectedDate <= monthEnd) {
          const key = format(projectedDate, "yyyy-MM-dd");
          if (!map.has(key)) map.set(key, []);
          map.get(key)!.push(sub);
        }
      } else if (sub.billingCycle === "weekly") {
        // Project weekly payments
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
  }, [subscriptions, currentMonth]);

  const days = useMemo(() => {
    const monthStart = startOfMonth(currentMonth);
    const monthEnd = endOfMonth(currentMonth);
    const allDays = eachDayOfInterval({ start: monthStart, end: monthEnd });

    // Pad the beginning with empty cells
    const startDayOfWeek = getDay(monthStart);
    const paddedDays: (Date | null)[] = [];
    for (let i = 0; i < startDayOfWeek; i++) {
      paddedDays.push(null);
    }
    paddedDays.push(...allDays);

    return paddedDays;
  }, [currentMonth]);

  // Total spend this month
  const monthlyTotal = useMemo(() => {
    let total = 0;
    subscriptionsByDate.forEach((subs) => {
      subs.forEach((s) => (total += s.amount));
    });
    return total;
  }, [subscriptionsByDate]);

  // Upcoming payments in this month
  const upcomingThisMonth = useMemo(() => {
    const items: { date: string; subs: Subscription[] }[] = [];
    const sortedKeys = Array.from(subscriptionsByDate.keys()).sort();
    for (const key of sortedKeys) {
      items.push({ date: key, subs: subscriptionsByDate.get(key)! });
    }
    return items;
  }, [subscriptionsByDate]);

  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const selectedSubs = selectedDate
    ? subscriptionsByDate.get(selectedDate) || []
    : [];

  if (isLoading) {
    return (
      <div className="p-6">
        <Skeleton className="h-96 rounded-lg" />
      </div>
    );
  }

  return (
    <div className="p-6 max-w-5xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight" data-testid="calendar-title">
            Payment Calendar
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            View upcoming subscription payment dates
          </p>
        </div>
        <div className="text-right">
          <p className="text-xs text-muted-foreground">This month's total</p>
          <p className="text-lg font-semibold tabular-nums" data-testid="month-total">
            ${monthlyTotal.toFixed(2)}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-6">
        {/* Calendar */}
        <Card>
          <CardContent className="p-4">
            {/* Month nav */}
            <div className="flex items-center justify-between mb-4">
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setCurrentMonth((m) => subMonths(m, 1))}
                data-testid="prev-month"
              >
                <ChevronLeft className="w-4 h-4" />
              </Button>
              <h2 className="text-sm font-semibold" data-testid="current-month">
                {format(currentMonth, "MMMM yyyy")}
              </h2>
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setCurrentMonth((m) => addMonths(m, 1))}
                data-testid="next-month"
              >
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>

            {/* Day labels */}
            <div className="grid grid-cols-7 mb-1">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                <div
                  key={d}
                  className="text-center text-xs text-muted-foreground py-2 font-medium"
                >
                  {d}
                </div>
              ))}
            </div>

            {/* Calendar grid */}
            <div className="grid grid-cols-7">
              {days.map((day, i) => {
                if (!day) {
                  return <div key={`empty-${i}`} className="aspect-square" />;
                }

                const dateKey = format(day, "yyyy-MM-dd");
                const daySubs = subscriptionsByDate.get(dateKey) || [];
                const hasSubs = daySubs.length > 0;
                const isSelected = selectedDate === dateKey;
                const today = isToday(day);

                return (
                  <button
                    key={dateKey}
                    onClick={() =>
                      setSelectedDate(isSelected ? null : dateKey)
                    }
                    data-testid={`calendar-day-${dateKey}`}
                    className={`aspect-square flex flex-col items-center justify-center rounded-md text-sm relative transition-colors ${
                      isSelected
                        ? "bg-primary text-primary-foreground"
                        : today
                          ? "bg-accent font-medium"
                          : "hover:bg-accent/50"
                    }`}
                  >
                    <span className={today && !isSelected ? "font-semibold" : ""}>
                      {format(day, "d")}
                    </span>
                    {hasSubs && (
                      <div className="flex gap-0.5 mt-0.5">
                        {daySubs.slice(0, 3).map((s, idx) => (
                          <span
                            key={idx}
                            className="w-1.5 h-1.5 rounded-full"
                            style={{
                              backgroundColor: isSelected
                                ? "white"
                                : s.color,
                            }}
                          />
                        ))}
                        {daySubs.length > 3 && (
                          <span className="text-[9px] text-muted-foreground leading-none">
                            +{daySubs.length - 3}
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>

        {/* Side panel */}
        <div className="space-y-4">
          {selectedDate && selectedSubs.length > 0 ? (
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground mb-3">
                  {format(parseISO(selectedDate), "EEEE, MMMM d")}
                </p>
                <div className="space-y-3">
                  {selectedSubs.map((sub) => (
                    <div
                      key={sub.id}
                      className="flex items-center gap-2.5"
                      data-testid={`selected-sub-${sub.id}`}
                    >
                      <div
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: sub.color }}
                      />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">
                          {sub.name}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {sub.billingCycle}
                        </p>
                      </div>
                      <p className="text-sm font-semibold tabular-nums shrink-0">
                        ${sub.amount.toFixed(2)}
                      </p>
                    </div>
                  ))}
                  <div className="pt-2 border-t border-border flex justify-between items-center">
                    <p className="text-xs text-muted-foreground">Total</p>
                    <p className="text-sm font-semibold tabular-nums">
                      $
                      {selectedSubs
                        .reduce((sum, s) => sum + s.amount, 0)
                        .toFixed(2)}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground mb-1">
                  Select a date to see payments
                </p>
                <p className="text-sm text-muted-foreground">
                  Colored dots indicate payment days
                </p>
              </CardContent>
            </Card>
          )}

          {/* Upcoming list */}
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground mb-3 font-medium">
                Payments this month
              </p>
              {upcomingThisMonth.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No payments this month
                </p>
              ) : (
                <div className="space-y-2.5">
                  {upcomingThisMonth.map(({ date, subs }) => (
                    <div key={date}>
                      <p className="text-xs text-muted-foreground mb-1">
                        {format(parseISO(date), "MMM d")}
                      </p>
                      {subs.map((sub) => (
                        <div
                          key={sub.id}
                          className="flex items-center justify-between py-1"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: sub.color }}
                            />
                            <span className="text-sm truncate max-w-[140px]">
                              {sub.name}
                            </span>
                          </div>
                          <span className="text-sm tabular-nums font-medium">
                            ${sub.amount.toFixed(2)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
