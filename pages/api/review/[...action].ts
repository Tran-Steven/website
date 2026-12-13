import type { NextApiRequest, NextApiResponse } from "next";

const { createHandler } = require("../../../lib/review/http.cjs");
const handle = createHandler({ deploymentAllowed: process.env.REVIEW_PRODUCTION_BUILD === "1" });

export const config = { api: { bodyParser: false } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  await handle(req, res);
}
