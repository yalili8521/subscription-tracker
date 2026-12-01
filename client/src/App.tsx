import { Switch, Route, Router } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/dashboard";
import EmailsPage from "@/pages/emails";
import ReviewPage from "@/pages/review";
import AgentsPage from "@/pages/agents";
import LoginPage from "@/pages/login";
import { AppShell } from "@/components/app-shell";
import { ThemeProvider } from "@/components/theme-provider";
import { useState, useEffect, createContext, useContext } from "react";
import { Loader2 } from "lucide-react";

interface UserInfo {
  email: string;
  name: string;
  picture: string;
}

const UserContext = createContext<UserInfo | null>(null);
export function useUser() {
  return useContext(UserContext);
}

function AppRouter() {
  return (
    <AppShell>
      <Switch>
        <Route path="/" component={Dashboard} />
        <Route path="/emails" component={EmailsPage} />
        <Route path="/review" component={ReviewPage} />
        <Route path="/agents" component={AgentsPage} />
        <Route component={NotFound} />
      </Switch>
    </AppShell>
  );
}

function AuthGate({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<"loading" | "authenticated" | "unauthenticated">("loading");
  const [user, setUser] = useState<UserInfo | null>(null);

  useEffect(() => {
    fetch("/api/auth?action=check", { credentials: "include" })
      .then(async (res) => {
        if (res.ok) {
          const data = await res.json();
          setUser(data.user);
          setStatus("authenticated");
        } else {
          setStatus("unauthenticated");
        }
      })
      .catch(() => setStatus("unauthenticated"));
  }, []);

  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (status === "unauthenticated") {
    return (
      <LoginPage
        onSuccess={(u) => {
          setUser(u);
          setStatus("authenticated");
        }}
      />
    );
  }

  return <UserContext.Provider value={user}>{children}</UserContext.Provider>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <Toaster />
          <AuthGate>
            <Router hook={useHashLocation}>
              <AppRouter />
            </Router>
          </AuthGate>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
