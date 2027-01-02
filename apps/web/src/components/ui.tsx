import type { GuildSummary, LedgerTransactionView, MoneyUnit } from "@corpbot/shared";
import { discordGuildIconUrl, formatMoney, formatSignedMoney, nextMemberAvatarSource } from "@corpbot/shared";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowDownRight, ArrowUpRight, ChevronDown, ChevronLeft, MoreHorizontal, Settings } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  cancelBackdropDismiss,
  createBackdropDismissState,
  noteBackdropPointerDown,
  shouldDismissOnBackdropRelease,
} from "../lib/backdrop-dismiss";
import { useNavigate } from "react-router";
import { SERVER_INSTALLATION_ENABLED } from "../lib/features";
import { installedGuilds } from "../lib/guilds";
import { avatarSourceAfterFailures, identityPopoverFocusable, memberIdentityPopoverBlocksDismiss } from "../lib/member-identity-overlay";

function useMaxWidth(width: number): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && window.matchMedia(`(max-width: ${width}px)`).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(`(max-width: ${width}px)`);
    const apply = () => setMatches(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [width]);
  return matches;
}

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

export function Activity({
  items,
  unit,
  symbol,
  hour12 = true,
}: {
  items: LedgerTransactionView[];
  unit: MoneyUnit;
  symbol: string;
  hour12?: boolean;
}) {
  if (items.length === 0) return <p className="muted">No entries yet. /work in Discord is how a balance starts.</p>;
  return (
    <div>
      {items.map((item) => (
        <div className="row" key={item.id}>
          <div>
            <strong>{item.label}</strong>
            <div className="muted">{new Date(item.at).toLocaleString(undefined, { hour12 })}</div>
          </div>
          <Delta value={item.delta} unit={unit} symbol={symbol} />
        </div>
      ))}
    </div>
  );
}

export function Avatar({
  src,
  sources,
  label,
  className,
}: {
  src?: string | null;
  sources?: readonly string[];
  label: string;
  className: string;
}) {
  const letter = label.trim().slice(0, 1).toUpperCase() || "?";
  const chain = sources && sources.length > 0 ? sources : src ? [src] : [];
  const chainKey = chain.join("|");
  const imageRef = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  useEffect(() => {
    setFailed(new Set());
    setLoadedSrc(null);
  }, [chainKey]);
  const current = avatarSourceAfterFailures(chain, failed);
  const settled = !current || loadedSrc === current;
  const markFailed = (failedSrc: string | null) => {
    if (!failedSrc) return;
    setLoadedSrc((previous) => (previous === failedSrc ? null : previous));
    setFailed((previous) => {
      if (previous.has(failedSrc)) return previous;
      const next = new Set(previous);
      next.add(failedSrc);
      const advanced = nextMemberAvatarSource(chain, failedSrc);
      if (advanced === null && next.size === 0) return previous;
      return next;
    });
  };
  useEffect(() => {
    const node = imageRef.current;
    if (!current || !node || !node.complete) return;
    if (node.naturalWidth > 0) setLoadedSrc(current);
    else markFailed(node.getAttribute("src"));
  }, [current]);
  return (
    <span className={className} aria-hidden="true" data-avatar-state={!current ? "initials" : settled ? "image" : "loading"}>
      {current ? (
        <img
          key={current}
          ref={imageRef}
          src={current}
          alt=""
          data-pending={settled ? undefined : "true"}
          onLoad={(event) => {
            if (event.currentTarget.naturalWidth > 0) setLoadedSrc(current);
            else markFailed(event.currentTarget.getAttribute("src"));
          }}
          onError={(event) => {
            markFailed(event.currentTarget.getAttribute("src"));
          }}
        />
      ) : null}
      {settled && current ? null : letter}
    </span>
  );
}

export function ServerMenu({ guilds, currentId, canAdd }: { guilds: GuildSummary[]; currentId?: string; canAdd: boolean }) {
  const navigate = useNavigate();
  const mobile = useMaxWidth(859);
  const installed = installedGuilds(guilds);
  const installedCurrent = installed.find((guild) => guild.id === currentId);
  const current = installedCurrent ?? guilds.find((guild) => guild.id === currentId);
  const label = current?.name ?? "Server";
  const showAdd = canAdd || !SERVER_INSTALLATION_ENABLED;
  const addEnabled = canAdd && SERVER_INSTALLATION_ENABLED;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="trigger server-trigger" aria-label={`Current server, ${label}`}>
        <Avatar
          className="server-icon"
          src={installedCurrent ? discordGuildIconUrl(installedCurrent.id, installedCurrent.icon) : null}
          label={label}
        />
        <span className="truncate server-name">{label}</span>
        <ChevronDown className="server-chevron" size={16} aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="menu server-menu"
          align={mobile ? "center" : "end"}
          sideOffset={mobile ? 8 : 0}
          collisionPadding={mobile ? 12 : 0}
        >
          {installed.map((guild) => {
            const selected = guild.id === currentId;
            return (
              <div className="menu-row" key={guild.id} data-current={selected ? "true" : undefined}>
                <DropdownMenu.Item
                  aria-current={selected ? "true" : undefined}
                  onSelect={() => navigate(`/app/${guild.id}`)}
                >
                  <Avatar className="server-icon" src={discordGuildIconUrl(guild.id, guild.icon)} label={guild.name} />
                  <span className="truncate">{guild.name}</span>
                </DropdownMenu.Item>
                {guild.canEditSettings ? (
                  <DropdownMenu.Item
                    className="menu-cog"
                    aria-label={`Settings for ${guild.name}`}
                    onSelect={() => navigate(`/app/${guild.id}/settings`)}
                  >
                    <Settings size={16} aria-hidden="true" />
                  </DropdownMenu.Item>
                ) : null}
              </div>
            );
          })}
          {showAdd ? (
            <DropdownMenu.Item
              disabled={!addEnabled}
              onSelect={(event) => {
                if (!addEnabled) {
                  event.preventDefault();
                  return;
                }
                navigate("/app/add-server");
              }}
            >
              <span className="server-icon" aria-hidden="true">
                +
              </span>
              <span className="truncate">Add server</span>
            </DropdownMenu.Item>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function ProfileMenu({
  name,
  username,
  avatarUrl,
  onPreferences,
  onLogout,
}: {
  name: string;
  username?: string;
  avatarUrl: string;
  onPreferences: () => void;
  onLogout: () => void;
}) {
  const display = name.trim();
  const handle = username?.trim() ?? "";
  const primary = display || handle || "Account";
  const showHandle = handle.length > 0 && handle !== primary;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="trigger avatar-trigger" aria-label={`Account menu for ${primary}`}>
        <Avatar className="avatar" src={avatarUrl} label={primary} />
        <span className="avatar-copy">
          <span className="avatar-name">{primary}</span>
          {showHandle ? <span className="avatar-handle">{handle}</span> : null}
        </span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="end">
          <DropdownMenu.Item onSelect={onPreferences}>Preferences</DropdownMenu.Item>
          <DropdownMenu.Item onSelect={onLogout}>Sign out</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function MemberMenu({
  userId,
  name,
  onFire,
  onLeave,
}: {
  userId: string;
  name: string;
  onFire?: () => Promise<void>;
  onLeave?: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState<"fire" | "leave" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = confirming === "fire" ? onFire : confirming === "leave" ? onLeave : undefined;
  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        if (open || pending) return;
        setConfirming(null);
        setError(null);
      }}
    >
      <DropdownMenu.Trigger className="trigger member-menu-trigger" aria-label={`Actions for ${name}`}>
        <MoreHorizontal size={16} aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align="end" sideOffset={6} collisionPadding={12}>
          {confirming ? (
            <div className="menu-confirm">
              <p>{confirming === "fire" ? `Fire ${name}?` : "Leave this corporation?"}</p>
              {error ? <p className="loss">{error}</p> : null}
              <div className="menu-confirm-actions">
                <button
                  className="pill decline"
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    if (!run) return;
                    setPending(true);
                    setError(null);
                    void run().catch((caught: unknown) => {
                      setError(caught instanceof Error ? caught.message : confirming === "fire" ? "Not fired." : "Not left.");
                      setPending(false);
                    });
                  }}
                >
                  {pending ? (confirming === "fire" ? "Firing" : "Leaving") : confirming === "fire" ? "Fire" : "Leave"}
                </button>
                <button
                  className="pill ghost"
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setConfirming(null);
                    setError(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              <DropdownMenu.Item asChild>
                <a href={`https://discord.com/users/${userId}`} target="_blank" rel="noopener noreferrer">
                  View Discord profile
                </a>
              </DropdownMenu.Item>
              {onLeave ? (
                <DropdownMenu.Item
                  className="menu-danger"
                  onSelect={(event) => {
                    event.preventDefault();
                    setConfirming("leave");
                  }}
                >
                  Leave corporation
                </DropdownMenu.Item>
              ) : null}
              {onFire ? (
                <DropdownMenu.Item
                  className="menu-danger"
                  onSelect={(event) => {
                    event.preventDefault();
                    setConfirming("fire");
                  }}
                >
                  Fire member…
                </DropdownMenu.Item>
              ) : null}
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function OfferMenu({ userId, name, onRescind }: { userId: string; name: string; onRescind: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="trigger member-menu-trigger" aria-label={`Actions for ${name}`}>
          <MoreHorizontal size={16} aria-hidden="true" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu" align="end" sideOffset={6} collisionPadding={12}>
            <DropdownMenu.Item asChild>
              <a href={`https://discord.com/users/${userId}`} target="_blank" rel="noopener noreferrer">
                View Discord profile
              </a>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="menu-danger" onSelect={() => setOpen(true)}>
              Rescind offer
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <ConfirmDialog
        open={open}
        name={name}
        onOpenChange={setOpen}
        onConfirm={onRescind}
      />
    </>
  );
}

function ConfirmDialog({
  open,
  name,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  name: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        if (!next) setError(null);
        onOpenChange(next);
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="modal-overlay" />
        <AlertDialog.Content className="modal">
          <AlertDialog.Title>Rescind offer to {name}?</AlertDialog.Title>
          <AlertDialog.Description>
            This withdraws the offer immediately. {name} is notified, and you can send a new offer afterwards.
          </AlertDialog.Description>
          {error ? <p className="loss">{error}</p> : null}
          <div className="modal-actions">
            <button
              className="pill decline"
              type="button"
              disabled={pending}
              onClick={() => {
                setPending(true);
                setError(null);
                void onConfirm()
                  .then(() => onOpenChange(false))
                  .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Not rescinded."))
                  .finally(() => setPending(false));
              }}
            >
              {pending ? "Rescinding" : "Rescind offer"}
            </button>
            <AlertDialog.Cancel className="pill ghost" disabled={pending}>
              Cancel
            </AlertDialog.Cancel>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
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

export function Modal({
  open,
  title,
  onClose,
  onBack,
  closeDisabled = false,
  backdropDismissDisabled = false,
  children,
  wide = false,
  className,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  onBack?: () => void;
  closeDisabled?: boolean;
  backdropDismissDisabled?: boolean;
  children: ReactNode;
  wide?: boolean;
  className?: string;
}) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dismiss = useRef(createBackdropDismissState());
  const onCloseRef = useRef(onClose);
  const closeDisabledRef = useRef(closeDisabled);
  const backdropDismissDisabledRef = useRef(backdropDismissDisabled);
  onCloseRef.current = onClose;
  closeDisabledRef.current = closeDisabled;
  backdropDismissDisabledRef.current = backdropDismissDisabled;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const focusable = () => {
      const dialogNodes = [...(dialog?.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])") ?? [])].filter(
        (node) => !node.hasAttribute("disabled"),
      );
      return [...dialogNodes, ...identityPopoverFocusable()];
    };
    focusable()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !closeDisabledRef.current) {
        if (memberIdentityPopoverBlocksDismiss()) return;
        onCloseRef.current();
      }
      if (event.key !== "Tab") return;
      const nodes = focusable();
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first?.focus();
      } else if (active instanceof HTMLElement && identityPopoverFocusable().includes(active)) {
        const popoverNodes = identityPopoverFocusable();
        const index = popoverNodes.indexOf(active);
        if (!event.shiftKey && index === popoverNodes.length - 1) {
          event.preventDefault();
          first?.focus();
        } else if (event.shiftKey && index === 0) {
          event.preventDefault();
          const dialogNodes = nodes.filter((node) => !popoverNodes.includes(node));
          (dialogNodes.at(-1) ?? last)?.focus();
        }
      }
    };
    const onPointerUp = (event: PointerEvent) => {
      const releasedOnBackdrop = overlayRef.current !== null && event.target === overlayRef.current;
      if (shouldDismissOnBackdropRelease(dismiss.current, releasedOnBackdrop, !closeDisabledRef.current && !backdropDismissDisabledRef.current)) {
        onCloseRef.current();
      }
    };
    const onPointerCancel = () => cancelBackdropDismiss(dismiss.current);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      previous?.focus();
    };
  }, [open]);
  if (!open) return null;
  const close = () => {
    if (!closeDisabled) onClose();
  };
  return (
    <div
      ref={overlayRef}
      className="modal-overlay"
      onPointerDown={(event) => {
        noteBackdropPointerDown(dismiss.current, event.target === event.currentTarget);
      }}
    >
      <div
        ref={dialogRef}
        className={["modal", wide ? "wide" : "", className].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        aria-labelledby="corp-modal-title"
      >
        <div className="modal-head">
          <div className="modal-title">
            {onBack ? (
              <button type="button" className="icon-button" aria-label="Back" onClick={onBack} disabled={closeDisabled}>
                <ChevronLeft size={20} aria-hidden="true" />
              </button>
            ) : null}
            <h2 id="corp-modal-title">{title}</h2>
          </div>
          <button type="button" className="icon-button" aria-label="Close" onClick={close} disabled={closeDisabled}>
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
