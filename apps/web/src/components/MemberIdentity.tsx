import { discordMemberAvatarSources } from "@corpbot/shared";
import * as Popover from "@radix-ui/react-popover";
import { noteMemberIdentityPopoverClosed } from "../lib/member-identity-overlay.js";
import { Avatar } from "./ui.js";

export {
  identityPopoverFocusable,
  memberIdentityPopoverBlocksDismiss,
  memberIdentityPopoverOpen,
} from "../lib/member-identity-overlay.js";

export type MemberIdentityPerson = {
  userId: string;
  name: string;
  username?: string | null;
  avatar?: string | null;
  guildAvatar?: string | null;
};

export function MemberIdentity({
  guildId,
  person,
  interactive = true,
  size = "compact",
}: {
  guildId: string;
  person: MemberIdentityPerson;
  interactive?: boolean;
  size?: "compact" | "large";
}) {
  const name = person.name.trim() || "Member";
  const sources = discordMemberAvatarSources({
    guildId,
    userId: person.userId,
    guildAvatar: person.guildAvatar ?? null,
    avatar: person.avatar ?? null,
    size: 128,
  });
  const body = (
    <>
      <Avatar className={size === "large" ? "avatar member-identity-avatar large" : "avatar member-identity-avatar"} sources={sources} label={name} />
      <span className="member-identity-name">{name}</span>
    </>
  );
  if (!interactive) {
    return <span className="member-identity">{body}</span>;
  }
  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (!open) noteMemberIdentityPopoverClosed();
      }}
    >
      <Popover.Trigger className="member-identity trigger" aria-label={`Identity for ${name}`}>
        {body}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="member-identity-popover"
          data-member-identity-popover=""
          sideOffset={8}
          collisionPadding={12}
          align="start"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            event.stopPropagation();
          }}
        >
          <MemberIdentityCard guildId={guildId} person={person} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function MemberIdentityCard({ guildId, person }: { guildId: string; person: MemberIdentityPerson }) {
  const name = person.name.trim() || "Member";
  const username = person.username?.trim() || "";
  const sources = discordMemberAvatarSources({
    guildId,
    userId: person.userId,
    guildAvatar: person.guildAvatar ?? null,
    avatar: person.avatar ?? null,
    size: 128,
  });
  return (
    <div className="member-identity-card">
      <Avatar className="avatar member-identity-avatar large" sources={sources} label={name} />
      <div className="member-identity-card-copy">
        <strong>{name}</strong>
        {username ? <span className="muted">@{username}</span> : null}
      </div>
    </div>
  );
}

export function memberIdentityFrom(input: {
  userId: string;
  name: string;
  username?: string | null;
  avatar?: string | null;
  guildAvatar?: string | null;
}): MemberIdentityPerson {
  return {
    userId: input.userId,
    name: input.name,
    username: input.username ?? null,
    avatar: input.avatar ?? null,
    guildAvatar: input.guildAvatar ?? null,
  };
}
