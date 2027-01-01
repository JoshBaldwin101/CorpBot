import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/domains/services.js";
import { AppError } from "../src/errors.js";
import { createAttestation } from "../src/governance/attestation.js";

type Job = {
  dbPath: string;
  guildId: string;
  userId: string;
  notificationId: string;
  action: "accept" | "decline";
};

process.on("message", (job: Job) => {
  try {
    const sqlite = openDatabase(job.dbPath);
    const services = createServices(sqlite);
    services.notifications.respond({
      guildId: job.guildId,
      userId: job.userId,
      id: job.notificationId,
      action: job.action,
      via: job.action === "accept" ? "web" : "discord",
      attestation:
        job.action === "accept"
          ? createAttestation({
              guildId: job.guildId,
              subjectUserId: job.userId,
              purpose: "job_recipient",
              lookup: { status: "member", isBot: false },
            })
          : undefined,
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
