import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/domains/services.js";
import { AppError } from "../src/errors.js";

type Job = {
  dbPath: string;
  guildId: string;
  runId: string;
  userId: string;
  requestId: string;
  expectedVersion: number;
  quoteHash: string;
};

process.on("message", (job: Job) => {
  void (async () => {
  try {
    const sqlite = openDatabase(job.dbPath);
    const services = createServices(sqlite);
    const result = await services.cargo.review.approve(
      job.guildId,
      job.runId,
      {
        userId: job.userId,
        username: "Rae",
        capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true },
      },
      job.requestId,
      job.expectedVersion,
      job.quoteHash,
    ) as { transactionId?: string; amount?: number };
    services.cargo.close();
    sqlite.close();
    process.send?.({ ok: true, transactionId: result.transactionId, amount: result.amount });
  } catch (error) {
    process.send?.({
      ok: false,
      code: error instanceof AppError ? error.code : "ERR",
      message: error instanceof Error ? error.message : "failed",
    });
  } finally {
    process.exit(0);
  }
  })();
});
