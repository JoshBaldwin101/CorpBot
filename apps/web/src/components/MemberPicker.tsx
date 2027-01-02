import { Search, X } from "lucide-react";
import { useRef, useState } from "react";
import { MemberIdentity, memberIdentityFrom } from "./MemberIdentity.js";
import { apiGet } from "../lib/api.js";
import { displayPerson } from "../lib/governance.js";
import { createMemberSearchSession } from "../lib/member-search-session.js";
import {
  memberHitDisplayName,
  memberHitUsername,
  memberSearchMessage,
  type MemberHit,
  type MemberSearchStatus,
} from "../lib/members.js";

export function useMemberPicker(searchPath: string | null) {
  const pathRef = useRef(searchPath);
  pathRef.current = searchPath;
  const session = useRef(
    createMemberSearchSession({
      search: async (query) => {
        const path = pathRef.current;
        if (!path) return [];
        return apiGet<{ members: MemberHit[]; notice?: string | null }>(`${path}?q=${encodeURIComponent(query)}`);
      },
    }),
  );
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<MemberHit | null>(null);
  const [hits, setHits] = useState<MemberHit[]>([]);
  const [status, setStatus] = useState<MemberSearchStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function reset() {
    session.current.reset();
    setQuery("");
    setSelected(null);
    setHits([]);
    setStatus("idle");
    setError(null);
    setNotice(null);
  }

  function choose(hit: MemberHit) {
    session.current.reset();
    setSelected(hit);
    setQuery(memberHitDisplayName(hit));
    setHits([]);
    setStatus("idle");
    setError(null);
    setNotice(null);
  }

  function search(raw: string) {
    setQuery(raw);
    setSelected(null);
    if (!pathRef.current) {
      session.current.reset();
      setHits([]);
      setStatus("idle");
      setError(null);
      setNotice(null);
      return;
    }
    session.current.search(raw, (outcome) => {
      if (outcome.kind === "idle") {
        setHits([]);
        setStatus("idle");
        setError(null);
        setNotice(null);
        return;
      }
      if (outcome.kind === "loading") {
        setHits([]);
        setStatus("loading");
        setError(null);
        setNotice(null);
        return;
      }
      if (outcome.kind === "ready") {
        if (outcome.selected) {
          choose(outcome.selected);
          return;
        }
        setHits(outcome.members);
        setStatus("ready");
        setError(null);
        setNotice(null);
        return;
      }
      if (outcome.kind === "empty") {
        setHits([]);
        setStatus("empty");
        setError(null);
        setNotice(outcome.notice ?? null);
        return;
      }
      setHits([]);
      setStatus("error");
      setError(outcome.message);
      setNotice(null);
    });
  }

  return { query, selected, hits, status, error, notice, search, choose, clear: reset, reset };
}

function MemberPickerIdentity({
  guildId,
  hit,
  fallback,
  interactive = false,
}: {
  guildId?: string;
  hit: MemberHit | null;
  fallback: string;
  interactive?: boolean;
}) {
  const name = hit ? memberHitDisplayName(hit) : displayPerson(fallback);
  const username = hit ? memberHitUsername(hit) : null;
  if (!hit) {
    return (
      <span className="offer-person-copy">
        <strong className="offer-person-name">{name}</strong>
      </span>
    );
  }
  return (
    <>
      <MemberIdentity
        guildId={guildId ?? ""}
        interactive={interactive}
        person={memberIdentityFrom({
          userId: hit.userId,
          name,
          username,
          avatar: hit.avatar ?? null,
          guildAvatar: hit.guildAvatar ?? null,
        })}
      />
      {username ? <span className="offer-person-username">{username}</span> : null}
    </>
  );
}

export function MemberPicker(props: {
  guildId?: string;
  label: string;
  labelId: string;
  query: string;
  selected: MemberHit | null;
  hits: MemberHit[];
  status?: MemberSearchStatus;
  error?: string | null;
  notice?: string | null;
  resultsLabel: string;
  placeholder?: string;
  onQueryChange: (value: string) => void;
  onChoose: (hit: MemberHit) => void;
  onClear: () => void;
}) {
  const message = memberSearchMessage(props.status ?? (props.hits.length > 0 ? "ready" : "idle"), props.error, props.notice);
  return (
    <div className="offer-field">
      <span id={props.labelId}>{props.label}</span>
      {props.selected ? (
        <div className="offer-selected">
          <MemberPickerIdentity guildId={props.guildId} hit={props.selected} fallback={props.query || "Member"} interactive />
          <button className="offer-clear" type="button" aria-label={`Clear ${props.label.toLowerCase()}`} onClick={props.onClear}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <>
          <div className="offer-search">
            <Search size={16} aria-hidden="true" />
            <input
              value={props.query}
              onChange={(event) => props.onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
              placeholder={props.placeholder ?? "Search by name or username"}
              aria-labelledby={props.labelId}
              autoComplete="off"
            />
            {props.query ? (
              <button className="offer-clear" type="button" aria-label="Clear search" onClick={props.onClear}>
                <X size={16} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {props.hits.length > 0 ? (
            <div className="offer-results" role="listbox" aria-label={props.resultsLabel}>
              {props.hits.map((hit) => (
                <button
                  className="offer-result"
                  type="button"
                  role="option"
                  aria-selected="false"
                  key={hit.userId}
                  onClick={() => props.onChoose(hit)}
                >
                  <MemberPickerIdentity guildId={props.guildId} hit={hit} fallback={memberHitDisplayName(hit)} />
                </button>
              ))}
            </div>
          ) : message ? (
            <p className={props.status === "error" ? "loss offer-search-status" : "muted offer-search-status"} role="status">
              {message}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
