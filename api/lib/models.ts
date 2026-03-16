import mongoose, { Schema, Document } from "mongoose";

// Subscription
export interface ISubscription extends Document {
  userId: string;
  name: string;
  amount: number;
  currency: string;
  billingCycle: string;
  category: string;
  nextPaymentDate: string;
  color: string;
  icon: string;
  status: string;
  notes: string | null;
  source: string;
}

const subscriptionSchema = new Schema<ISubscription>(
  {
    userId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    amount: { type: Number, required: true },
    currency: { type: String, default: "USD" },
    billingCycle: { type: String, required: true },
    category: { type: String, required: true },
    nextPaymentDate: { type: String, required: true },
    color: { type: String, default: "#01696F" },
    icon: { type: String, default: "credit-card" },
    status: { type: String, default: "active" },
    notes: { type: String, default: null },
    source: { type: String, default: "manual" },
  },
  {
    timestamps: false,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, any>) => {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Parsed Email
export interface IParsedEmail extends Document {
  userId: string;
  gmailMessageId: string | null;
  subject: string;
  sender: string;
  date: string;
  detectedService: string | null;
  detectedAmount: number | null;
  detectedCycle: string | null;
  imported: number;
}

const parsedEmailSchema = new Schema<IParsedEmail>(
  {
    userId: { type: String, required: true, index: true },
    gmailMessageId: { type: String, default: null },
    subject: { type: String, required: true },
    sender: { type: String, required: true },
    date: { type: String, required: true },
    detectedService: { type: String, default: null },
    detectedAmount: { type: Number, default: null },
    detectedCycle: { type: String, default: null },
    imported: { type: Number, default: 0 },
  },
  {
    timestamps: false,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, any>) => {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

export const Subscription =
  mongoose.models.Subscription ||
  mongoose.model<ISubscription>("Subscription", subscriptionSchema);

export const ParsedEmail =
  mongoose.models.ParsedEmail ||
  mongoose.model<IParsedEmail>("ParsedEmail", parsedEmailSchema);
