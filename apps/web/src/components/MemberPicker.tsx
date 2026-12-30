import { discordAvatarUrl } from "@corpbot/shared";
import { Search, X } from "lucide-react";
import { useRef, useState } from "react";
import { Avatar } from "./ui.js";
import { apiGet } from "../lib/api.js";
import { displayPerson } from "../lib/governance.js";
import { memberHitDisplayName, memberHitUsername, memberSearchQuery, type MemberHit } from "../lib/members.js";

export function useMemberPicker(searchPath: string | null) {
  const searchSeq = useRef(0);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<MemberHit | null>(null);
  const [hits, setHits] = useState<MemberHit[]>([]);

  function reset() {
    searchSeq.current += 1;
    setQuery("");
    setSelected(null);
    setHits([]);
  }

  function choose(hit: MemberHit) {
    searchSeq.current += 1;
    setSelected(hit);
    setQuery(memberHitDisplayName(hit));
    setHits([]);
  }

  async function search(raw: string) {
    const parsed = memberSearchQuery(raw);
    const seq = ++searchSeq.current;
    setQuery(raw);
    setSelected(null);
    if (!parsed.query || !searchPath) {
      setHits([]);
      return;
    }
    try {
      const found = await apiGet<{ members: MemberHit[] }>(`${searchPath}?q=${encodeURIComponent(parsed.query)}`);
      if (seq !== searchSeq.current) return;
      if (parsed.userId) {
        const match = found.members.find((hit) => hit.userId === parsed.userId) ?? null;
        if (match) {
          choose(match);
          return;
        }
      }
      setHits(found.members);
    } catch {
      if (seq !== searchSeq.current) return;
      setHits([]);
    }
  }

  return { query, selected, hits, search, choose, clear: reset, reset };
}

function MemberIdentity({ hit, fallback }: { hit: MemberHit | null; fallback: string }) {
  const name = hit ? memberHitDisplayName(hit) : displayPerson(fallback);
  const username = hit ? memberHitUsername(hit) : null;
  return (
    <>
      <Avatar className="avatar offer-avatar" src={hit ? discordAvatarUrl(hit.userId, hit.avatar ?? null) : null} label={name} />
      <span className="offer-person-copy">
        <strong className="offer-person-name">{name}</strong>
        {username ? <span className="offer-person-username">{username}</span> : null}
      </span>
    </>
  );
}

export function MemberPicker(props: {
  label: string;
  labelId: string;
  query: string;
  selected: MemberHit | null;
  hits: MemberHit[];
  resultsLabel: string;
  placeholder?: string;
  onQueryChange: (value: string) => void;
  onChoose: (hit: MemberHit) => void;
  onClear: () => void;
}) {
  return (
    <div className="offer-field">
      <span id={props.labelId}>{props.label}</span>
      {props.selected ? (
        <div className="offer-selected">
          <MemberIdentity hit={props.selected} fallback={props.query || props.selected.userId || "Member"} />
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
              placeholder={props.placeholder ?? "Name or user ID"}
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
                  <MemberIdentity hit={hit} fallback={memberHitDisplayName(hit)} />
                </button>
              ))}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
