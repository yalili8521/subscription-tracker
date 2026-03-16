import type { VercelRequest, VercelResponse } from "@vercel/node";
import { connectDB } from "../lib/db";
import { ParsedEmail } from "../lib/models";
export default async function handler(req: VercelRequest, res: VercelResponse) {
  await connectDB();

  if (req.method === "GET") {
    const emails = await ParsedEmail.find().sort({ _id: 1 });
    return res.json(emails.map((e) => e.toJSON()));
  }

  res.setHeader("Allow", "GET");
  return res.status(405).json({ message: "Method not allowed" });
}
