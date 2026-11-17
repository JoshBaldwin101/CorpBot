import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/domains/services.js";
import { AppError } from "../src/errors.js";

type Job = {
  dbPath: string;
  guildId: string;
  from: { userId: string; username: string };
  to: { userId: string; username: string };
  amount: number;
  idempotencyKey: string;
};

process.on("message", (job: Job) => {
  try {
    const sqlite = openDatabase(job.dbPath);
    const services = createServices(sqlite);
    const result = services.economy.transfer(job);
    sqlite.close();
    process.send?.({ ok: true, result });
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
