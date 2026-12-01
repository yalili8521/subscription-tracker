import { Link, useLocation } from "wouter";
import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { PerplexityAttribution } from "@/components/PerplexityAttribution";
import { useIsMobile } from "@/hooks/use-mobile";
import { useState, useEffect } from "react";
import { useUser } from "@/App";
import {
  LayoutDashboard,
  Mail,
  ClipboardList,
  Bot,
  Sun,
  Moon,
  Repeat,
  Menu,
  X,
  LogOut,
} from "lucide-react";

const navItems = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/review", label: "Review Queue", icon: ClipboardList },
  { href: "/emails", label: "Gmail Import", icon: Mail },
  { href: "/agents", label: "Agent Access", icon: Bot },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  const { theme, toggleTheme } = useTheme();
  const isMobile = useIsMobile();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const user = useUser();

  // Close sidebar on navigation
  useEffect(() => {
    setSidebarOpen(false);
  }, [location]);

  return (
    <div className="flex h-screen bg-background">
      {/* Mobile header */}
      {isMobile && (
        <header className="fixed top-0 left-0 right-0 z-50 h-14 border-b border-border bg-sidebar flex items-center px-4 gap-3">
          <Button
            size="icon"
            variant="ghost"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="w-8 h-8"
          >
            {sidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </Button>
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-primary flex items-center justify-center">
              <Repeat className="w-3.5 h-3.5 text-primary-foreground" />
            </div>
            <span className="font-semibold text-sm tracking-tight">SubTracker</span>
          </div>
        </header>
      )}

      {/* Overlay for mobile */}
      {isMobile && sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`
          ${isMobile
            ? `fixed top-14 left-0 bottom-0 z-50 w-60 transition-transform duration-200 ${
                sidebarOpen ? "translate-x-0" : "-translate-x-full"
              }`
            : "w-60"
          }
          border-r border-border bg-sidebar flex flex-col
        `}
      >
        {/* Desktop logo */}
        {!isMobile && (
          <div className="p-4 flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
              <Repeat className="w-4 h-4 text-primary-foreground" />
            </div>
            <span className="font-semibold text-sm tracking-tight text-sidebar-foreground">
              SubTracker
            </span>
          </div>
        )}

        <nav className="flex-1 px-3 py-2 space-y-0.5">
          {navItems.map((item) => {
            const isActive = location === item.href;
            return (
              <Link key={item.href} href={item.href}>
                <div
                  data-testid={`nav-${item.label.toLowerCase().replace(/\s/g, "-")}`}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-md text-sm cursor-pointer transition-colors ${
                    isActive
                      ? "bg-sidebar-accent text-sidebar-foreground font-medium"
                      : "text-muted-foreground hover:text-sidebar-foreground hover:bg-sidebar-accent/50"
                  }`}
                >
                  <item.icon className="w-4 h-4 shrink-0" />
                  {item.label}
                </div>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-sidebar-border">
          {user && (
            <div className="flex items-center gap-2 mb-2 px-1">
              {user.picture ? (
                <img src={user.picture} alt="" className="w-6 h-6 rounded-full shrink-0" referrerPolicy="no-referrer" />
              ) : (
                <div className="w-6 h-6 rounded-full bg-primary/20 shrink-0" />
              )}
              <span className="text-xs text-muted-foreground truncate">{user.email}</span>
            </div>
          )}
          <div className="flex items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              onClick={toggleTheme}
              data-testid="theme-toggle"
              className="w-8 h-8"
            >
              {theme === "dark" ? (
                <Sun className="w-4 h-4" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </Button>
            <Button
              size="icon"
              variant="ghost"
              onClick={async () => {
                await fetch("/api/auth?action=logout", { method: "POST", credentials: "include" });
                window.location.reload();
              }}
              data-testid="logout-btn"
              className="w-8 h-8 text-muted-foreground"
              title="Sign out"
            >
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </div>

        <PerplexityAttribution />
      </aside>

      {/* Main content */}
      <main className={`flex-1 overflow-auto ${isMobile ? "pt-14" : ""}`}>
        {children}
      </main>
    </div>
  );
}
