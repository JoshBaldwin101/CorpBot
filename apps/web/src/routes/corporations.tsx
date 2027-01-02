import { companyListSchema, type CompanyListItem } from "@corpbot/shared";
import { Search } from "lucide-react";
import { useEffect, useRef } from "react";
import { useParams, useSearchParams } from "react-router";
import { CorporationCard } from "../components/CorporationCard";
import { Pagination } from "../components/Pagination";
import { StateMessage } from "../components/ui";
import { useGet } from "../lib/api";
import { isGuildId } from "../lib/app-route";
import { SERVER_INSTALLATION_ENABLED } from "../lib/features";
import {
  corporationCountLabel,
  filterCorporations,
  paginate,
  parseOwnership,
  parsePage,
  parseSort,
  sortCorporations,
  type CorporationSort,
  type OwnershipFilter,
} from "../lib/corporations";
import { usePageFault, useShell } from "./shell";

function Chevron() {
  return <span className="registry-chevron" aria-hidden="true" />;
}

function registryParams(values: { q: string; ownership: OwnershipFilter; sort: CorporationSort; page: number }) {
  const search = new URLSearchParams();
  if (values.q.trim()) search.set("q", values.q);
  if (values.ownership !== "all") search.set("ownership", values.ownership);
  if (values.sort !== "name") search.set("sort", values.sort);
  if (values.page > 1) search.set("page", String(values.page));
  return search;
}

export function Companies() {
  const { guildId = "" } = useParams();
  const { guilds } = useShell();
  const guild = guilds.find((item) => item.id === guildId);
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const ownership = parseOwnership(params.get("ownership"));
  const sort = parseSort(params.get("sort"));
  const requestedPage = parsePage(params.get("page"));
  const listRef = useRef<HTMLDivElement>(null);
  const state = useGet<{ companies: CompanyListItem[]; moneyUnit: "usd" | "custom"; currencySymbol: string }>(
    guild?.botInstalled && isGuildId(guildId) ? `/api/guilds/${guildId}/corporations` : null,
  );

  function writeParams(next: { q?: string; ownership?: OwnershipFilter; sort?: CorporationSort; page?: number }, resetPage = false) {
    const q = next.q ?? query;
    const own = next.ownership ?? ownership;
    const nextSort = next.sort ?? sort;
    const page = resetPage ? 1 : (next.page ?? requestedPage);
    setParams(registryParams({ q, ownership: own, sort: nextSort, page }), { replace: true });
  }

  const result = companyListSchema.safeParse(state.data);
  const parsed = result.success ? result.data : null;
  const filtered = parsed ? sortCorporations(filterCorporations(parsed.companies, query, ownership), sort) : [];
  const paged = paginate(filtered, requestedPage);
  const filtersActive = query.trim() !== "" || ownership !== "all";

  useEffect(() => {
    if (!result.success || paged.page === requestedPage) return;
    setParams(registryParams({ q: query, ownership, sort, page: paged.page }), { replace: true });
  }, [ownership, paged.page, query, requestedPage, result.success, setParams, sort]);

  const corporationsFailed = Boolean(guild?.botInstalled && !state.loading && (state.error || !parsed));
  usePageFault(corporationsFailed, state.reload);
  if (!guild) return null;
  if (!guild.botInstalled) {
    return (
      <section className="narrow">
        {SERVER_INSTALLATION_ENABLED ? (
          <StateMessage title={`${guild.name} does not have CorpBot yet.`}>
            Install it, then refresh this page. Existing records are kept if it was here before.
          </StateMessage>
        ) : (
          <StateMessage title={`${guild.name} is unavailable.`}>CorpBot isn't available on this server.</StateMessage>
        )}
      </section>
    );
  }
  if (state.loading && !state.data) {
    return (
      <section className="registry">
        <h1>Corporation registry</h1>
        <div className="skeleton" />
      </section>
    );
  }
  if (state.error || !parsed) {
    return null;
  }

  const listed = parsed;
  return (
    <section className="registry">
      <h1>Corporation registry</h1>
      <p className="registry-count">{corporationCountLabel(filtered.length)}</p>
      {listed.companies.length > 0 ? (
        <form
          className="registry-toolbar"
          onSubmit={(event) => {
            event.preventDefault();
          }}
        >
          <label className="registry-search">
            <Search size={16} aria-hidden="true" />
            <span className="sr-only">Search corporations</span>
            <input
              type="search"
              placeholder="Search corporations..."
              value={query}
              maxLength={40}
              onChange={(event) => writeParams({ q: event.target.value }, true)}
            />
          </label>
          <label className="registry-select">
            <span className="sr-only">Ownership</span>
            <span className="registry-select-field">
              <select value={ownership} onChange={(event) => writeParams({ ownership: parseOwnership(event.target.value) }, true)}>
                <option value="all">All ownership</option>
                <option value="private">Private</option>
                <option value="public">Public</option>
              </select>
            </span>
            <Chevron />
          </label>
          <label className="registry-select registry-sort">
            <span>Sort by:</span>
            <span className="registry-select-field">
              <select value={sort} onChange={(event) => writeParams({ sort: parseSort(event.target.value) }, true)}>
                <option value="name">Name</option>
                <option value="members-desc">Most members</option>
                <option value="members-asc">Least members</option>
              </select>
            </span>
            <Chevron />
          </label>
        </form>
      ) : null}
      {listed.companies.length === 0 ? (
        <p className="muted">No corporations yet. In Discord, use /corporation create.</p>
      ) : filtered.length === 0 ? (
        <p className="muted">
          No corporation matches your filters.{" "}
          {filtersActive ? (
            <button type="button" className="linkish" onClick={() => writeParams({ q: "", ownership: "all" }, true)}>
              Clear filters
            </button>
          ) : null}
        </p>
      ) : (
        <div className="registry-grid" ref={listRef}>
          {paged.items.map((company) => (
            <CorporationCard
              key={company.id}
              guildId={guildId}
              company={company}
              moneyUnit={listed.moneyUnit}
              currencySymbol={listed.currencySymbol}
            />
          ))}
        </div>
      )}
      <Pagination
        page={paged.page}
        pageCount={paged.pageCount}
        onPage={(page) => {
          writeParams({ page });
          listRef.current?.scrollIntoView({ block: "start" });
        }}
      />
    </section>
  );
}
