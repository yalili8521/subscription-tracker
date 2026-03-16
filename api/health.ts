import type { VercelRequest, VercelResponse } from "@vercel/node";

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  const hasUri = !!process.env.MONGODB_URI;
  const uriPrefix = process.env.MONGODB_URI ? process.env.MONGODB_URI.substring(0, 20) + "..." : "NOT SET";

  try {
    const mongoose = await import("mongoose");
    return res.json({
      status: "ok",
      hasUri,
      uriPrefix,
      mongooseVersion: mongoose.default.version
    });
  } catch (err: any) {
    return res.json({
      status: "error",
      hasUri,
      uriPrefix,
      error: err.message
    });
  }
}
