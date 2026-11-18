import { formatOwnership, ownershipPercent, type Overview } from "@corpbot/shared";
import { Link } from "react-router";

const VISIBLE = 6;

export function CorporationList({
  guildId,
  corporations,
  companiesEnabled,
  onRetry,
}: {
  guildId: string;
  corporations: Overview["corporations"];
  companiesEnabled: boolean;
  onRetry: () => void;
}) {
  return (
    <section className="overview-holdings" aria-labelledby="your-corporations">
      <h2 id="your-corporations">Your corporations</h2>
      {corporations.status === "error" ? (
        <p className="muted">
          Couldn't load your corporations.{" "}
          <button type="button" className="linkish" onClick={onRetry}>
            Retry
          </button>
        </p>
      ) : corporations.items.length === 0 ? (
        <p className="muted">
          You don't own shares in a corporation yet.
          {companiesEnabled ? (
            <>
              {" "}
              <Link to={`/app/${guildId}/corporations`}>Corporations</Link>
            </>
          ) : null}
        </p>
      ) : (
        <>
          {corporations.items.slice(0, VISIBLE).map((item) => {
            const percent = ownershipPercent(item.shares, item.issuedShares);
            return (
              <Link className="holding" key={item.companyId} to={`/app/${guildId}/corporations/${item.companyId}`}>
                <span className="holding-top">
                  <span className="truncate" title={item.name}>
                    {item.name}
                  </span>
                  {item.isCeo ? <span className="ceo-tag">CEO</span> : null}
                </span>
                <span className="holding-bottom">
                  <span>
                    {item.shares} {item.shares === 1 ? "share" : "shares"}
                  </span>
                  {percent !== null ? <span>{formatOwnership(percent)}</span> : null}
                </span>
              </Link>
            );
          })}
          {corporations.total > VISIBLE ? (
            <Link className="view-all" to={`/app/${guildId}/corporations`}>
              View all
            </Link>
          ) : null}
        </>
      )}
    </section>
  );
}
