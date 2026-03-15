import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormDescription,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  CheckCircle2,
  Tv,
  Music,
  Palette,
  Dumbbell,
  Cloud,
  Shield,
  Bot,
  Home,
  Play,
  CreditCard,
  Mail,
  Car,
  Utensils,
  Wifi,
  Smartphone,
  BookOpen,
  Gamepad2,
  Heart,
  Package,
} from "lucide-react";
import { useState, useEffect } from "react";

const formSchema = z.object({
  name: z.string().min(1, "Name is required"),
  amount: z.coerce.number().positive("Amount must be greater than 0"),
  currency: z.string().default("USD"),
  billingCycle: z.string().min(1, "Select a billing cycle"),
  category: z.string().min(1, "Select a category"),
  nextPaymentDate: z.string().min(1, "Select the next payment date"),
  color: z.string().default("#01696F"),
  icon: z.string().default("credit-card"),
  status: z.string().default("active"),
  notes: z.string().optional().nullable(),
});

type FormValues = z.infer<typeof formSchema>;

const categories = [
  { value: "streaming", label: "Streaming", icon: Tv },
  { value: "software", label: "Software", icon: Cloud },
  { value: "utilities", label: "Utilities", icon: Wifi },
  { value: "insurance", label: "Insurance", icon: Shield },
  { value: "gym", label: "Gym & Fitness", icon: Dumbbell },
  { value: "food", label: "Food & Delivery", icon: Utensils },
  { value: "transportation", label: "Transportation", icon: Car },
  { value: "education", label: "Education", icon: BookOpen },
  { value: "gaming", label: "Gaming", icon: Gamepad2 },
  { value: "health", label: "Health", icon: Heart },
  { value: "other", label: "Other", icon: Package },
];

const cycles = [
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "yearly", label: "Yearly" },
];

const iconOptions = [
  { value: "tv", label: "TV", icon: Tv },
  { value: "music", label: "Music", icon: Music },
  { value: "palette", label: "Design", icon: Palette },
  { value: "dumbbell", label: "Fitness", icon: Dumbbell },
  { value: "cloud", label: "Cloud", icon: Cloud },
  { value: "shield", label: "Shield", icon: Shield },
  { value: "bot", label: "AI/Bot", icon: Bot },
  { value: "home", label: "Home", icon: Home },
  { value: "play", label: "Play", icon: Play },
  { value: "credit-card", label: "Card", icon: CreditCard },
  { value: "mail", label: "Mail", icon: Mail },
  { value: "smartphone", label: "Phone", icon: Smartphone },
  { value: "book-open", label: "Book", icon: BookOpen },
  { value: "gamepad-2", label: "Game", icon: Gamepad2 },
  { value: "heart", label: "Health", icon: Heart },
  { value: "utensils", label: "Food", icon: Utensils },
];

const colors = [
  { value: "#01696F", label: "Teal" },
  { value: "#E50914", label: "Red" },
  { value: "#1DB954", label: "Green" },
  { value: "#FF9900", label: "Orange" },
  { value: "#5B2C8B", label: "Purple" },
  { value: "#0066CC", label: "Blue" },
  { value: "#10A37F", label: "Mint" },
  { value: "#FF0000", label: "Bright Red" },
  { value: "#3B82F6", label: "Sky Blue" },
  { value: "#78716C", label: "Gray" },
  { value: "#D97706", label: "Amber" },
  { value: "#EC4899", label: "Pink" },
];

interface AddSubscriptionSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AddSubscriptionSheet({ open, onOpenChange }: AddSubscriptionSheetProps) {
  const { toast } = useToast();
  const [submitted, setSubmitted] = useState(false);

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: "",
      amount: 0,
      currency: "USD",
      billingCycle: "monthly",
      category: "software",
      nextPaymentDate: "",
      color: "#01696F",
      icon: "credit-card",
      status: "active",
      notes: "",
    },
  });

  // Reset form when sheet opens
  useEffect(() => {
    if (open) {
      form.reset();
      setSubmitted(false);
    }
  }, [open, form]);

  const createMutation = useMutation({
    mutationFn: (data: FormValues) =>
      apiRequest("POST", "/api/subscriptions", {
        ...data,
        source: "manual",
        notes: data.notes || null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/subscriptions"] });
      setSubmitted(true);
    },
    onError: (err: Error) => {
      toast({
        title: "Failed to add subscription",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-lg p-0 flex flex-col">
        <SheetHeader className="px-6 pt-6 pb-0">
          <SheetTitle>Add Subscription</SheetTitle>
          <SheetDescription>
            Enter the details of a recurring payment
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="flex-1 px-6 pb-6">
          {submitted ? (
            <div className="py-16 text-center">
              <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-4">
                <CheckCircle2 className="w-6 h-6 text-primary" />
              </div>
              <h2 className="text-lg font-semibold mb-1">Subscription added</h2>
              <p className="text-sm text-muted-foreground mb-6">
                It will appear on your dashboard and calendar.
              </p>
              <div className="flex gap-3 justify-center">
                <Button
                  variant="secondary"
                  onClick={() => {
                    form.reset();
                    setSubmitted(false);
                  }}
                  data-testid="add-another-btn"
                >
                  Add another
                </Button>
                <Button
                  onClick={() => onOpenChange(false)}
                  data-testid="close-sheet-btn"
                >
                  Done
                </Button>
              </div>
            </div>
          ) : (
            <Form {...form}>
              <form
                onSubmit={form.handleSubmit((data) =>
                  createMutation.mutate(data)
                )}
                className="space-y-5 pt-4"
              >
                {/* Service name */}
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Service name</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="e.g. Netflix, Spotify, Adobe CC..."
                          {...field}
                          data-testid="manual-input-name"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Amount & Billing Cycle */}
                <div className="grid grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="amount"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Amount</FormLabel>
                        <FormControl>
                          <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">
                              $
                            </span>
                            <Input
                              type="number"
                              step="0.01"
                              min="0"
                              className="pl-7"
                              {...field}
                              data-testid="manual-input-amount"
                            />
                          </div>
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="billingCycle"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Billing cycle</FormLabel>
                        <Select
                          onValueChange={field.onChange}
                          value={field.value}
                        >
                          <FormControl>
                            <SelectTrigger data-testid="manual-select-cycle">
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {cycles.map((c) => (
                              <SelectItem key={c.value} value={c.value}>
                                {c.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Category & Next Payment Date */}
                <div className="grid grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="category"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Category</FormLabel>
                        <Select
                          onValueChange={field.onChange}
                          value={field.value}
                        >
                          <FormControl>
                            <SelectTrigger data-testid="manual-select-category">
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {categories.map((c) => (
                              <SelectItem key={c.value} value={c.value}>
                                <span className="flex items-center gap-2">
                                  <c.icon className="w-3.5 h-3.5" />
                                  {c.label}
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="nextPaymentDate"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Next payment date</FormLabel>
                        <FormControl>
                          <Input
                            type="date"
                            {...field}
                            data-testid="manual-input-date"
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Icon picker */}
                <FormField
                  control={form.control}
                  name="icon"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Icon</FormLabel>
                      <div className="grid grid-cols-8 gap-2">
                        {iconOptions.map((opt) => {
                          const isSelected = field.value === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => field.onChange(opt.value)}
                              title={opt.label}
                              data-testid={`icon-${opt.value}`}
                              className={`flex flex-col items-center justify-center p-2 rounded-md border transition-colors ${
                                isSelected
                                  ? "border-primary bg-primary/5 text-primary"
                                  : "border-transparent bg-muted/50 text-muted-foreground hover:bg-muted"
                              }`}
                            >
                              <opt.icon className="w-4 h-4" />
                              <span className="text-[10px] mt-1 leading-none">
                                {opt.label}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </FormItem>
                  )}
                />

                {/* Color picker */}
                <FormField
                  control={form.control}
                  name="color"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Color</FormLabel>
                      <div className="flex gap-2 flex-wrap">
                        {colors.map((c) => (
                          <button
                            key={c.value}
                            type="button"
                            onClick={() => field.onChange(c.value)}
                            title={c.label}
                            data-testid={`manual-color-${c.value}`}
                            className={`w-8 h-8 rounded-full transition-all ${
                              field.value === c.value
                                ? "ring-2 ring-offset-2 ring-primary scale-110"
                                : "hover:scale-105"
                            }`}
                            style={{ backgroundColor: c.value }}
                          />
                        ))}
                      </div>
                    </FormItem>
                  )}
                />

                {/* Status toggle */}
                <FormField
                  control={form.control}
                  name="status"
                  render={({ field }) => (
                    <FormItem className="flex items-center justify-between rounded-md border border-border p-3">
                      <div>
                        <FormLabel className="text-sm font-medium">
                          Active
                        </FormLabel>
                        <FormDescription className="text-xs">
                          Paused subscriptions won't count toward monthly totals
                        </FormDescription>
                      </div>
                      <FormControl>
                        <Switch
                          checked={field.value === "active"}
                          onCheckedChange={(checked) =>
                            field.onChange(checked ? "active" : "paused")
                          }
                          data-testid="manual-status-toggle"
                        />
                      </FormControl>
                    </FormItem>
                  )}
                />

                {/* Notes */}
                <FormField
                  control={form.control}
                  name="notes"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Notes (optional)</FormLabel>
                      <FormControl>
                        <Textarea
                          placeholder="Any additional details about this subscription..."
                          className="resize-none"
                          rows={3}
                          {...field}
                          value={field.value || ""}
                          data-testid="manual-input-notes"
                        />
                      </FormControl>
                    </FormItem>
                  )}
                />

                {/* Preview */}
                {form.watch("name") && (
                  <div className="rounded-md border border-border p-3">
                    <p className="text-xs text-muted-foreground mb-2 font-medium">
                      Preview
                    </p>
                    <div className="flex items-center gap-3">
                      <div
                        className="w-9 h-9 rounded-md flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: form.watch("color") + "1A",
                        }}
                      >
                        {(() => {
                          const selectedIcon = iconOptions.find(
                            (i) => i.value === form.watch("icon")
                          );
                          const IconComp = selectedIcon?.icon || CreditCard;
                          return (
                            <IconComp
                              className="w-4 h-4"
                              style={{ color: form.watch("color") }}
                            />
                          );
                        })()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">
                          {form.watch("name")}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {form.watch("category")} &middot;{" "}
                          {form.watch("billingCycle")}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-semibold tabular-nums">
                          $
                          {Number(form.watch("amount") || 0).toFixed(2)}
                        </p>
                        {form.watch("status") === "paused" && (
                          <span className="text-xs text-muted-foreground">
                            Paused
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Submit */}
                <div className="flex gap-3 pt-1 pb-4">
                  <Button
                    type="button"
                    variant="secondary"
                    className="flex-1"
                    onClick={() => form.reset()}
                    data-testid="manual-reset-btn"
                  >
                    Reset
                  </Button>
                  <Button
                    type="submit"
                    className="flex-1"
                    disabled={createMutation.isPending}
                    data-testid="manual-submit-btn"
                  >
                    {createMutation.isPending
                      ? "Adding..."
                      : "Add subscription"}
                  </Button>
                </div>
              </form>
            </Form>
          )}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
