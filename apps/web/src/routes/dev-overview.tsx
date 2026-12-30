import { formatChangePercent, formatChartTime, formatMoney, formatSignedMoney } from "@corpbot/shared";
import { BalanceChart } from "../components/BalanceChart";
import { ChangeBreakdown } from "../components/ChangeBreakdown";
import { MobileNav } from "../components/MobileNav";
import { RangeTabs } from "../components/RangeTabs";
import { Brand } from "../components/ui";

const money = (amount: number) => formatMoney(amount, "usd");
const signed = (amount: number) => formatSignedMoney(amount, "usd");
const points = [
  { at: "2026-11-17T00:00:00.000Z", value: 25 },
  { at: "2026-11-17T15:00:00.000Z", value: 35 },
  { at: "2026-11-17T15:05:00.000Z", value: 40 },
  { at: "2026-11-17T18:00:00.000Z", value: 40 },
];

export function DevOverview() {
  return (
    <div className="app">
      <header className="app-bar">
        <div className="nav-cluster">
          <Brand to="/dev/overview" />
          <nav className="nav-row desktop-nav" aria-label="Sections">
            <a className="active" href="/dev/overview">
              Overview
            </a>
            <a href="/dev/overview">Corporations</a>
          </nav>
        </div>
        <div className="header-end">
          <div className="server-slot">
            <button type="button" className="trigger server-trigger">
              <span className="server-icon" aria-hidden="true">
                T
              </span>
              <span className="truncate server-name">The Boardroom</span>
            </button>
          </div>
          <div className="nav-row header-tools">
            <button type="button" className="trigger avatar-trigger" aria-label="Account menu for Josh">
              <span className="avatar" aria-hidden="true">
                J
              </span>
              <span className="avatar-name">Josh</span>
            </button>
          </div>
        </div>
      </header>
      <main className="app-main">
        <section className="overview">
          <div className="overview-metric">
            <p className="metric-label">Cash balance</p>
            <h1 className="metric-value">{money(40)}</h1>
            <p className="metric-change gain">
              {signed(15)} ({formatChangePercent(60)})<span className="period">Today's change</span>
            </p>
          </div>
          <section className="overview-holdings" aria-labelledby="your-corporations">
            <h2 id="your-corporations">Your corporations</h2>
            <a className="holding" href="/dev/overview">
              <span className="holding-top">
                <span className="truncate">Northwind Freight</span>
                <span className="ceo-tag">CEO</span>
              </span>
              <span className="holding-bottom">
                <span>100 shares</span>
                <span>100%</span>
              </span>
            </a>
            <a className="holding" href="/dev/overview">
              <span className="holding-top">
                <span className="truncate">Harbor and Pine</span>
              </span>
              <span className="holding-bottom">
                <span>40 shares</span>
                <span>40%</span>
              </span>
            </a>
          </section>
          <div className="overview-chart">
            <BalanceChart
              points={points}
              change={15}
              formatValue={money}
              formatTime={formatChartTime}
              interpolation="linear"
            />
          </div>
          <div className="overview-ranges">
            <RangeTabs value="1D" onChange={() => undefined} />
          </div>
          <div className="overview-breakdown">
            <ChangeBreakdown
              rows={[
                { key: "wages", label: "Wages earned", amount: 10 },
                { key: "received", label: "Payments received", amount: 5 },
              ]}
              formatAmount={signed}
            />
          </div>
        </section>
      </main>
      <MobileNav guildId="100000000000000001" pollUnread={false} unreadCount={1} previewActive="overview" />
    </div>
  );
}
