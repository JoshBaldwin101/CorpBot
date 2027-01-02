import type { ReviewerQueueScope } from "@corpbot/shared";
import { Link } from "react-router";
import {
  asQueueRow,
  cargoQueueSummary,
  reviewerQueueDetail,
  reviewerQueuePayment,
  reviewerQueueStatus,
  reviewerQueueTime,
  type ReviewerQueueMoney,
  type ReviewerQueueRow,
} from "../../lib/cargo-queue";
import { rememberReviewerScope, rememberReviewerScroll } from "../../lib/cargo-queue-session";
import { MemberIdentity, memberIdentityFrom } from "../MemberIdentity";

export function ReviewerQueueList({
  guildId,
  scope,
  runs,
  money,
  empty,
  loading,
  error,
  partialError,
}: {
  guildId: string;
  scope: ReviewerQueueScope;
  runs: ReviewerQueueRow[];
  money: ReviewerQueueMoney;
  empty: string;
  loading: boolean;
  error?: string;
  partialError?: string;
}) {
  if (error && runs.length === 0) return <p className="muted">{error}</p>;
  if (loading && runs.length === 0) return <p className="muted">Loading voyages</p>;
  if (runs.length === 0) return <p className="muted">{empty}</p>;
  return (
    <div className="cargo-queue" role="list">
      {partialError ? <p className="muted cargo-queue-partial">{partialError}</p> : null}
      {runs.map((run) => {
        const row = asQueueRow(run);
        const status = reviewerQueueStatus(row, scope);
        const detail = reviewerQueueDetail(row, scope);
        const payment = reviewerQueuePayment(row, scope, money);
        const when = reviewerQueueTime(row, scope);
        const cargo = cargoQueueSummary(row.lines);
        return (
          <div key={row.id} role="listitem">
            <Link
              className={`cargo-queue-row ${status.tone}`}
              to={`/app/${guildId}/cargo/${row.id}`}
              onClick={() => {
                rememberReviewerScope(guildId, scope === "flagged" ? "review" : scope);
                rememberReviewerScroll(guildId, scope === "flagged" ? "review" : scope, window.scrollY);
              }}
            >
              <div className="cargo-queue-main">
                {row.ownerUserId ? (
                  <MemberIdentity
                    guildId={guildId}
                    interactive={false}
                    person={memberIdentityFrom({
                      userId: row.ownerUserId,
                      name: row.ownerName || "Player",
                      username: row.ownerUsername,
                      avatar: row.ownerAvatar,
                      guildAvatar: row.ownerGuildAvatar,
                    })}
                  />
                ) : (
                  <strong className="cargo-queue-owner">{row.ownerName || "Player"}</strong>
                )}
                <span className="cargo-queue-voyage">#{row.number}</span>
                <p className="cargo-queue-route">
                  {row.vesselName}
                  <span aria-hidden="true"> · </span>
                  {row.fromPort} → {row.toPort}
                </p>
                {cargo ? <p className="cargo-queue-cargo">{cargo}</p> : null}
              </div>
              <div className="cargo-queue-meta">
                {payment ? <span className={`cargo-queue-pay ${payment.tone}`}>{payment.text}</span> : null}
                <span className={`cargo-queue-status ${status.tone}${status.outline ? " outline" : ""}`}>{status.label}</span>
                {detail && detail !== status.label ? <span className={`cargo-queue-issue ${status.tone === "loss" ? "loss" : ""}`}>{detail}</span> : null}
                {when ? <span className="cargo-queue-time">{when}</span> : null}
              </div>
            </Link>
          </div>
        );
      })}
    </div>
  );
}
