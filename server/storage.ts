import {
  type Subscription,
  type InsertSubscription,
  type ParsedEmail,
  type InsertParsedEmail,
} from "@shared/schema";
import {
  Subscription as SubscriptionModel,
  ParsedEmail as ParsedEmailModel,
} from "../api/_lib/models";
import { connectDB } from "./db";

export interface IStorage {

  getSubscriptions(): Promise<Subscription[]>;
  getSubscription(id: string): Promise<Subscription | undefined>;
  createSubscription(sub: InsertSubscription): Promise<Subscription>;
  updateSubscription(id: string, sub: Partial<InsertSubscription>): Promise<Subscription | undefined>;
  deleteSubscription(id: string): Promise<boolean>;
  getParsedEmails(): Promise<ParsedEmail[]>;
  createParsedEmail(email: InsertParsedEmail): Promise<ParsedEmail>;
  markEmailImported(id: string): Promise<ParsedEmail | undefined>;
}

class MongoStorage implements IStorage {
  async getSubscriptions(): Promise<Subscription[]> {
    const docs = await SubscriptionModel.find().sort({ _id: 1 });
    return docs.map((d) => d.toJSON() as unknown as Subscription);
  }

  async getSubscription(id: string): Promise<Subscription | undefined> {
    try {
      const doc = await SubscriptionModel.findById(id);
      return doc ? (doc.toJSON() as unknown as Subscription) : undefined;
    } catch {
      return undefined;
    }
  }

  async createSubscription(sub: InsertSubscription): Promise<Subscription> {
    const doc = await SubscriptionModel.create(sub);
    return doc.toJSON() as unknown as Subscription;
  }

  async updateSubscription(id: string, updates: Partial<InsertSubscription>): Promise<Subscription | undefined> {
    try {
      const doc = await SubscriptionModel.findByIdAndUpdate(id, updates, { new: true });
      return doc ? (doc.toJSON() as unknown as Subscription) : undefined;
    } catch {
      return undefined;
    }
  }

  async deleteSubscription(id: string): Promise<boolean> {
    try {
      const doc = await SubscriptionModel.findByIdAndDelete(id);
      return !!doc;
    } catch {
      return false;
    }
  }

  async getParsedEmails(): Promise<ParsedEmail[]> {
    const docs = await ParsedEmailModel.find().sort({ _id: 1 });
    return docs.map((d) => d.toJSON() as unknown as ParsedEmail);
  }

  async createParsedEmail(email: InsertParsedEmail): Promise<ParsedEmail> {
    const doc = await ParsedEmailModel.create(email);
    return doc.toJSON() as unknown as ParsedEmail;
  }

  async markEmailImported(id: string): Promise<ParsedEmail | undefined> {
    try {
      const doc = await ParsedEmailModel.findByIdAndUpdate(id, { imported: 1 }, { new: true });
      return doc ? (doc.toJSON() as unknown as ParsedEmail) : undefined;
    } catch {
      return undefined;
    }
  }
}

let storage: IStorage;

export async function initStorage(): Promise<IStorage> {
  await connectDB();
  storage = new MongoStorage();
  return storage;
}

export { storage };
