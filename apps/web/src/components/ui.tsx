import type { GuildSummary, LedgerTransactionView } from "@corpbot/shared";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";

export function Brand({ to = "/" }: { to?: string }) {
  return (
    <a className="brand" href={to}>
      <small>CORP INC.</small>
      CorpBot
    </a>
  );
}

export function Money({ amount, symbol }: { amount: number; symbol: string }) {
  return (
    <p className="balance">
      {new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(amount)}
      <span className="unit">{symbol}</span>
    </p>
  );
}

export function Delta({ value, symbol }: { value: number; symbol: string }) {
  const tone = value > 0 ? "gain" : value < 0 ? "loss" : "muted";
  const Icon = value > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`delta ${tone}`}>
      {value !== 0 && <Icon size={16} aria-hidden="true" />}
      {value > 0 ? "+" : ""}
      {value} {symbol}
    </span>
  );
}

export function Activity({ items, symbol }: { items: LedgerTransactionView[]; symbol: string }) {
  if (items.length === 0) return <p className="muted">No entries yet. /work in Discord is how a balance starts.</p>;
  return (
    <div>
      {items.map((item) => (
        <div className="row" key={item.id}>
          <div>
            <strong>{item.label}</strong>
            <div className="muted">{new Date(item.at).toLocaleString()}</div>
          </div>
          <Delta value={item.delta} symbol={symbol} />
        </div>
      ))}
    </div>
  );
}

export function ChartEmpty() {
  return (
    <section className="chart" aria-label="Balance chart">
      <div className="line" />
      <strong>No chart yet</strong>
      <p className="muted">This stays empty until the server has a real history. Nothing here is estimated.</p>
    </section>
  );
}

export function UniversePicker({ guilds, currentId }: { guilds: GuildSummary[]; currentId?: string }) {
  const navigate = useNavigate();
  const current = guilds.find((guild) => guild.id === currentId);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="trigger universe">{current?.name ?? "Choose a universe"}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="end">
          {guilds.map((guild) => (
            <DropdownMenu.Item key={guild.id} onSelect={() => navigate(`/app/${guild.id}`)}>
              {guild.name}
              {!guild.botInstalled ? " · not installed" : ""}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function ProfileMenu({ name, onLogout }: { name: string; onLogout: () => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="trigger muted">{name}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="end">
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
