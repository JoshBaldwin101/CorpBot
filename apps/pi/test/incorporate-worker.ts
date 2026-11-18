import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/domains/services.js";
import { AppError } from "../src/errors.js";

type Job = {
  dbPath: string;
  guildId: string;
  user: { userId: string; username: string };
  name: string;
  idempotencyKey: string;
  fee: number;
  deposit: number;
};

process.on("message", (job: Job) => {
  try {
    const sqlite = openDatabase(job.dbPath);
    const services = createServices(sqlite);
    const created = services.companies.create({
      guildId: job.guildId,
      founder: job.user,
      name: job.name,
      deposit: job.deposit,
      idempotencyKey: job.idempotencyKey,
      expectedQuote: { fee: job.fee, deposit: job.deposit, forumChannelId: null },
    });
    sqlite.close();
    process.send?.({ ok: true, companyId: created.companyId });
  } catch (error) {
    process.send?.({ ok: false, code: error instanceof AppError ? error.code : "ERR" });
  } finally {
    process.exit(0);
  }
});
