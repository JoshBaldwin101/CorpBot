import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/domains/services.js";
import { AppError } from "../src/errors.js";

type Job = {
  dbPath: string;
  guildId: string;
  userId: string;
  intentId: string;
  action: "confirm" | "cancel";
};

process.on("message", (job: Job) => {
  try {
    const sqlite = openDatabase(job.dbPath);
    const services = createServices(sqlite);
    const result =
      job.action === "confirm"
        ? services.payments.confirm({ guildId: job.guildId, userId: job.userId, intentId: job.intentId })
        : services.payments.cancel({ guildId: job.guildId, userId: job.userId, intentId: job.intentId });
    sqlite.close();
    process.send?.({ ok: true, content: result.content });
  } catch (error) {
    process.send?.({
      ok: false,
      code: error instanceof AppError ? error.code : "ERR",
      message: error instanceof Error ? error.message : "failed",
    });
  } finally {
    process.exit(0);
  }
});
