import type { GuildSummary, LedgerTransactionView, MoneyUnit } from "@corpbot/shared";
import { formatMoney, formatSignedMoney } from "@corpbot/shared";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { installedGuilds } from "../lib/guilds";

export function Brand({ to = "/" }: { to?: string }) {
  return (
    <a className="brand" href={to}>
      <small>CORP INC.</small>
      CorpBot
    </a>
  );
}

export function Money({ amount, unit, symbol }: { amount: number; unit: MoneyUnit; symbol: string }) {
  return <p className="metric-value">{formatMoney(amount, unit, symbol)}</p>;
}

export function Delta({ value, unit, symbol }: { value: number; unit: MoneyUnit; symbol: string }) {
  const tone = value > 0 ? "gain" : value < 0 ? "loss" : "muted";
  const Icon = value > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`delta ${tone}`}>
      {value !== 0 && <Icon size={16} aria-hidden="true" />}
      {formatSignedMoney(value, unit, symbol)}
    </span>
  );
}

export function Activity({ items, unit, symbol }: { items: LedgerTransactionView[]; unit: MoneyUnit; symbol: string }) {
  if (items.length === 0) return <p className="muted">No entries yet. /work in Discord is how a balance starts.</p>;
  return (
    <div>
      {items.map((item) => (
        <div className="row" key={item.id}>
          <div>
            <strong>{item.label}</strong>
            <div className="muted">{new Date(item.at).toLocaleString()}</div>
          </div>
          <Delta value={item.delta} unit={unit} symbol={symbol} />
        </div>
      ))}
    </div>
  );
}

export function ServerMenu({ guilds, currentId, canAdd }: { guilds: GuildSummary[]; currentId?: string; canAdd: boolean }) {
  const navigate = useNavigate();
  const installed = installedGuilds(guilds);
  const current = installed.find((guild) => guild.id === currentId) ?? guilds.find((guild) => guild.id === currentId);
  const label = current?.name ?? "Server";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="trigger server-trigger" aria-label={`Current server, ${label}`}>
        <span className="truncate server-name">{label}</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="end">
          {installed.map((guild) => (
            <DropdownMenu.Item key={guild.id} onSelect={() => navigate(`/app/${guild.id}`)}>
              {guild.name}
            </DropdownMenu.Item>
          ))}
          {canAdd ? <DropdownMenu.Item onSelect={() => navigate("/app/add-server")}>+ Add server</DropdownMenu.Item> : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function ProfileMenu({
  name,
  avatarUrl,
  settingsTo,
  onLogout,
}: {
  name: string;
  avatarUrl: string;
  settingsTo: string | null;
  onLogout: () => void;
}) {
  const navigate = useNavigate();
  const letter = name.trim().slice(0, 1).toUpperCase() || "?";
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="trigger avatar-trigger" aria-label={`Account menu for ${name}`}>
        <span className="avatar" aria-hidden="true">
          {brokenUrl === avatarUrl ? (
            letter
          ) : (
            <img src={avatarUrl} alt="" width={32} height={32} onError={() => setBrokenUrl(avatarUrl)} />
          )}
        </span>
        <span className="avatar-name">{name}</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="end">
          {settingsTo ? <DropdownMenu.Item onSelect={() => navigate(settingsTo)}>Wage</DropdownMenu.Item> : null}
          <DropdownMenu.Item onSelect={onLogout}>Sign out</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function StateMessage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rise">
      <h1>{title}</h1>
      <p className="lede">{children}</p>
    </section>
  );
}
