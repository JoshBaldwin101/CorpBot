import { createAttestation } from "../src/governance/attestation.js";
import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/domains/services.js";

type Job = {
  dbPath: string;
  op: "accept-share" | "rescind-share" | "vote" | "resign" | "accept-ceo" | "create-offer";
  lookedUpAt: string;
  guildId: string;
  userId: string;
  companyId: string;
  notificationId?: string;
  offerId?: string;
  processId?: string;
  roundId?: string;
  candidateUserId?: string;
  requestId?: string;
  leadershipVersion?: number;
  shares?: number;
  price?: number;
  recipientUserId?: string;
  purpose?: "share_buyer" | "share_recipient" | "voter" | "candidate" | "ceo_recipient" | "initiator";
};

process.on("message", (job: Job) => {
  const sqlite = openDatabase(job.dbPath);
  const services = createServices(sqlite, { governanceEnabled: true, clock: () => new Date(job.lookedUpAt) });
  const attest = (userId: string, purpose: NonNullable<Job["purpose"]>) =>
    createAttestation({
      guildId: job.guildId,
      subjectUserId: userId,
      purpose,
      lookup: { status: "member", username: userId, isBot: false },
      lookedUpAt: new Date(job.lookedUpAt),
    });
  try {
    if (job.op === "accept-share") {
      services.notifications.respond({
        guildId: job.guildId,
        userId: job.userId,
        id: job.notificationId ?? "",
        action: "accept",
        via: "web",
        now: new Date(job.lookedUpAt),
        attestation: attest(job.userId, "share_buyer"),
      });
    } else if (job.op === "rescind-share") {
      services.governance.rescindShareOffer({ guildId: job.guildId, sellerUserId: job.userId, companyId: job.companyId, offerId: job.offerId ?? "" });
    } else if (job.op === "vote") {
      services.governance.vote({
        guildId: job.guildId,
        voterUserId: job.userId,
        companyId: job.companyId,
        processId: job.processId ?? "",
        roundId: job.roundId ?? "",
        candidateUserId: job.candidateUserId ?? "",
        requestId: job.requestId ?? `vote-${job.userId}`,
        voter: attest(job.userId, "voter"),
        candidate: attest(job.candidateUserId ?? "", "candidate"),
      });
    } else if (job.op === "resign") {
      services.governance.resign({
        guildId: job.guildId,
        actorUserId: job.userId,
        companyId: job.companyId,
        requestId: job.requestId ?? `resign-${job.userId}`,
        leadershipVersion: job.leadershipVersion ?? 0,
      });
    } else if (job.op === "accept-ceo") {
      services.notifications.respond({
        guildId: job.guildId,
        userId: job.userId,
        id: job.notificationId ?? "",
        action: "accept",
        via: "discord",
        now: new Date(job.lookedUpAt),
        attestation: attest(job.userId, "ceo_recipient"),
      });
    } else if (job.op === "create-offer") {
      services.governance.createShareOffer({
        guildId: job.guildId,
        sellerUserId: job.userId,
        companyId: job.companyId,
        recipient: attest(job.recipientUserId ?? "", "share_recipient"),
        shares: job.shares ?? 1,
        price: job.price ?? 0,
        requestId: job.requestId ?? "create",
      });
    }
    process.send?.({ ok: true });
  } catch (error) {
    process.send?.({ ok: false, message: error instanceof Error ? error.message : "failed" });
  } finally {
    sqlite.close();
    process.exit(0);
  }
});
