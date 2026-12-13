import core from "../../lib/review/core.cjs";
import review from "../../lib/review/service.cjs";

export const config = { schedule: "7 * * * *" };

export default async function handler() {
  if (process.env.REVIEW_ENABLED !== "1") return new Response(null, { status: 204 });
  try {
    const configuration = core.configFromEnv();
    const result = await review.createService(configuration).publish();
    return Response.json({ delivery: result.delivery });
  } catch {
    return Response.json({ delivery: "unavailable" }, { status: 503 });
  }
}
