import type { CompanyListItem, MoneyUnit } from "@corpbot/shared";
import { Wallet } from "lucide-react";
import { Link } from "react-router";
import { corporationInitials, treasuryLabel } from "../lib/corporations";

export function CorporationCard({
  guildId,
  company,
  moneyUnit,
  currencySymbol,
}: {
  guildId: string;
  company: Pick<CompanyListItem, "id" | "name" | "listingStatus" | "memberCount" | "logoVersion"> & {
    treasury: number | null;
  };
  moneyUnit: MoneyUnit;
  currencySymbol: string;
}) {
  const status = company.listingStatus === "public" ? "Public" : "Private";
  const members = `${company.memberCount.toLocaleString("en-US")} ${company.memberCount === 1 ? "member" : "members"}`;
  const initials = corporationInitials(company.name);
  return (
    <Link className="corp-card" to={`/app/${guildId}/corporations/${company.id}`}>
      {company.logoVersion ? (
        <img
          className="corp-card-banner"
          src={`/api/guilds/${guildId}/corporations/${company.id}/logo?v=${company.logoVersion}`}
          alt=""
        />
      ) : (
        <span className="corp-card-banner corp-card-initials" data-len={Math.min(initials.length, 4)} aria-hidden="true">
          {initials}
        </span>
      )}
      <span className="corp-card-body">
        <strong className="corp-card-name">{company.name}</strong>
        <span className="corp-card-meta">
          {status} · {members}
        </span>
        <span className="corp-card-treasury">
          <Wallet size={15} aria-hidden="true" />
          <span>{treasuryLabel(company.treasury, moneyUnit, currencySymbol)}</span>
        </span>
      </span>
    </Link>
  );
}
