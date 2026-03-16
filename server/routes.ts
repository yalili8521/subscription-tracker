import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { insertSubscriptionSchema } from "@shared/schema";

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // Get all subscriptions
  app.get("/api/subscriptions", async (_req, res) => {
    const subs = await storage.getSubscriptions();
    res.json(subs);
  });

  // Get single subscription
  app.get("/api/subscriptions/:id", async (req, res) => {
    const sub = await storage.getSubscription(req.params.id);
    if (!sub) return res.status(404).json({ message: "Not found" });
    res.json(sub);
  });

  // Create subscription
  app.post("/api/subscriptions", async (req, res) => {
    const parsed = insertSubscriptionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.message });
    }
    const sub = await storage.createSubscription(parsed.data);
    res.status(201).json(sub);
  });

  // Update subscription
  app.patch("/api/subscriptions/:id", async (req, res) => {
    const sub = await storage.updateSubscription(req.params.id, req.body);
    if (!sub) return res.status(404).json({ message: "Not found" });
    res.json(sub);
  });

  // Delete subscription
  app.delete("/api/subscriptions/:id", async (req, res) => {
    const success = await storage.deleteSubscription(req.params.id);
    if (!success) return res.status(404).json({ message: "Not found" });
    res.json({ success: true });
  });

  // Get parsed emails
  app.get("/api/emails", async (_req, res) => {
    const emails = await storage.getParsedEmails();
    res.json(emails);
  });

  // Import email as subscription
  app.post("/api/emails/import", async (req, res) => {
    const id = req.query.id as string;
    const emails = await storage.getParsedEmails();
    const email = emails.find((e) => e.id === id);
    if (!email) return res.status(404).json({ message: "Email not found" });

    // Create subscription from email data
    const sub = await storage.createSubscription({
      name: email.detectedService || "Unknown Service",
      amount: email.detectedAmount || 0,
      currency: "USD",
      billingCycle: email.detectedCycle || "monthly",
      category: "software",
      nextPaymentDate: new Date(
        new Date(email.date).getTime() + 30 * 24 * 60 * 60 * 1000
      )
        .toISOString()
        .split("T")[0],
      color: "#01696F",
      icon: "mail",
      status: "active",
      notes: `Imported from email: ${email.subject}`,
      source: "email",
    });

    await storage.markEmailImported(id);
    res.status(201).json(sub);
  });

  return httpServer;
}
