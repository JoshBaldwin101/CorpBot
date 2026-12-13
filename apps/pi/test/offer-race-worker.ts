import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/domains/services.js";
import { AppError } from "../src/errors.js";

type Job = {
  dbPath: string;
  guildId: string;
  mode: "rescind";
  actorUserId: string;
  companyId: string;
  offerId: string;
};

process.on("message", (job: Job) => {
  try {
    const sqlite = openDatabase(job.dbPath);
    const services = createServices(sqlite);
    services.jobOffers.rescind({
      guildId: job.guildId,
      actorUserId: job.actorUserId,
      companyId: job.companyId,
      offerId: job.offerId,
    });
    sqlite.close();
    process.send?.({ ok: true });
  } catch (error) {
    process.send?.({
      ok: false,
      code: error instanceof AppError ? error.code : "ERR",
      status: error instanceof AppError ? error.status : 500,
      message: error instanceof Error ? error.message : "failed",
    });
  } finally {
    process.exit(0);
  }
});
