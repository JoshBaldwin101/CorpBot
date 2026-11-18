export type ForumInfo = {
  id: string;
  name: string;
  guildId: string;
  isForum: boolean;
  requiresTag: boolean;
  canView: boolean;
  canPost: boolean;
  canAttach: boolean;
  canReadHistory: boolean;
};

export type ForumMessage = {
  title: string;
  body: string;
  profileUrl: string;
  logo: { bytes: Buffer; filename: string } | null;
};

export type ForumPostRef = { threadId: string; messageId: string };

export type ForumAdapter = {
  listForums(guildId: string): Promise<ForumInfo[]>;
  getForum(guildId: string, channelId: string): Promise<ForumInfo | null>;
  createPost(forumId: string, message: ForumMessage): Promise<ForumPostRef>;
  editPost(threadId: string, messageId: string, message: ForumMessage, logo: "retain" | "replace" | "remove"): Promise<void>;
  findByProfile(forumId: string, profileUrl: string): Promise<ForumPostRef | "unknown" | null>;
  inspectThread(threadId: string): Promise<{ parentId: string | null; locked: boolean; archived: boolean } | null>;
  readStarter(threadId: string, messageId: string): Promise<{ authorIsBot: boolean; content: string } | null>;
};

export class ForumError extends Error {
  readonly code: "forbidden" | "missing" | "locked" | "timeout" | "unavailable" | "ambiguous";

  constructor(code: ForumError["code"], message: string) {
    super(message);
    this.name = "ForumError";
    this.code = code;
  }
}

export function forumBlocker(forum: ForumInfo | null, guildId: string): string | null {
  if (!forum || forum.guildId !== guildId) return "That forum is not in this server.";
  if (!forum.isForum) return "That channel is not a forum.";
  if (forum.requiresTag) return "That forum requires a tag. Choose one that does not, then set it to Gallery View.";
  if (!forum.canView || !forum.canPost || !forum.canAttach || !forum.canReadHistory) {
    return "CorpBot needs View Channel, Send Messages, Attach Files, and Read Message History in that forum.";
  }
  return null;
}
