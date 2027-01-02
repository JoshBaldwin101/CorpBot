import { useMemo, useState } from "react";
import { MemberIdentity, memberIdentityFrom } from "../MemberIdentity";

export type SearchOption = {
  id: string;
  name: string;
  username?: string | null;
  avatar?: string | null;
  guildAvatar?: string | null;
};

export function SearchSelect({
  label,
  value,
  options,
  onChange,
  placeholder = "Search",
  empty = "None",
  onQueryChange,
  remote = false,
  status,
  guildId,
}: {
  label: string;
  value: string;
  options: SearchOption[];
  onChange: (id: string) => void;
  placeholder?: string;
  empty?: string;
  onQueryChange?: (query: string) => void;
  remote?: boolean;
  status?: string | null;
  guildId?: string;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const selected = options.find((option) => option.id === value);
  const filtered = useMemo(() => {
    if (remote) return options;
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) => option.name.toLowerCase().includes(needle));
  }, [options, query, remote]);
  return (
    <label className="cargo-field search-select">
      <span>{label}</span>
      <input
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        value={open ? query : selected?.name ?? ""}
        placeholder={placeholder}
        onFocus={() => {
          setOpen(true);
          setQuery("");
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          onQueryChange?.(event.target.value);
        }}
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
            setActive((current) => Math.min(current + 1, Math.max(filtered.length - 1, 0)));
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((current) => Math.max(current - 1, 0));
          }
          if (event.key === "Enter" && filtered[active]) {
            event.preventDefault();
            onChange(filtered[active].id);
            setOpen(false);
          }
        }}
      />
      {open ? (
        <ul className="search-select-list" role="listbox">
          <li>
            <button type="button" aria-selected={value === ""} onMouseDown={(event) => event.preventDefault()} onClick={() => onChange("")}>
              {empty}
            </button>
          </li>
          {filtered.map((option) => (
            <li key={option.id}>
              <button
                type="button"
                aria-selected={option.id === value}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onChange(option.id);
                  setOpen(false);
                }}
              >
                {guildId && (option.avatar !== undefined || option.username !== undefined || option.guildAvatar !== undefined) ? (
                  <>
                    <MemberIdentity
                      guildId={guildId}
                      interactive={false}
                      person={memberIdentityFrom({
                        userId: option.id,
                        name: option.name,
                        username: option.username,
                        avatar: option.avatar,
                        guildAvatar: option.guildAvatar,
                      })}
                    />
                    {option.username ? <span className="muted">{option.username}</span> : null}
                  </>
                ) : (
                  option.name
                )}
              </button>
            </li>
          ))}
          {status ? (
            <li className="muted" role="status">
              {status}
            </li>
          ) : null}
        </ul>
      ) : null}
    </label>
  );
}
