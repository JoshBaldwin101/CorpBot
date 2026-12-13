import { describe, expect, it } from "vitest";
import { decodeNotificationCursor, encodeNotificationCursor, notificationViewSchema } from "./notifications.js";

describe("notification cursors", () => {
  it("round-trips a created time and id and rejects junk", () => {
    const createdAt = "2026-12-12T20:00:00.000Z";
    const id = "n0123456789abcdef01234567";
    const cursor = encodeNotificationCursor(createdAt, id);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeNotificationCursor(cursor)).toEqual({ createdAt, id });
    expect(decodeNotificationCursor("not a cursor")).toBeNull();
    expect(decodeNotificationCursor(encodeNotificationCursor(createdAt, "nope"))).toBeNull();
  });

  it("accepts a zero wage in the view", () => {
    const view = notificationViewSchema.parse({
      id: "n0123456789abcdef01234567",
      guildId: "100000000000000001",
      kind: "job_offer",
      interactive: true,
      title: "Job Offer",
      summary: "Job offer from Ada Co: 0 CR per day.",
      icon: "briefcase",
      source: "Ada Co",
      body: "You have received a job offer from Ada Co.",
      details: [{ label: "Daily wage", type: "money", value: "0", display: "0 CR" }],
      actions: [
        { id: "accept", label: "Accept", style: "accept" },
        { id: "decline", label: "Decline", style: "decline" },
      ],
      outcome: null,
      createdAt: "2026-12-12T20:00:00.000Z",
      expiresAt: "2026-12-19T20:00:00.000Z",
      readAt: null,
      subjectType: "job_offer",
      subjectId: "o0123456789abcdef012345678",
      stateRevision: 1,
    });
    expect(view.details[0]?.display).toBe("0 CR");
    expect(view.details[0]?.companyId).toBeUndefined();
  });

  it("keeps a corporation id and discord thread on a detail", () => {
    const view = notificationViewSchema.parse({
      id: "n0123456789abcdef01234567",
      guildId: "100000000000000001",
      kind: "job_offer",
      interactive: true,
      title: "Job Offer",
      summary: "Job offer from Ada Co.",
      icon: "briefcase",
      source: "Ada Co",
      body: null,
      details: [
        {
          label: "Corporation",
          type: "text",
          value: "Ada Co",
          display: "Ada Co",
          companyId: "c0123456789abcdef01234567",
          channelId: "400000000000000099",
        },
      ],
      actions: [],
      outcome: null,
      createdAt: "2026-12-12T20:00:00.000Z",
      expiresAt: null,
      readAt: null,
      subjectType: "job_offer",
      subjectId: "o0123456789abcdef012345678",
      stateRevision: 1,
    });
    expect(view.details[0]?.companyId).toBe("c0123456789abcdef01234567");
    expect(view.details[0]?.channelId).toBe("400000000000000099");
  });
});
