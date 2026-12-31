import type { Attestation } from "../governance/attestation.js";

export type StoredDetail = {
  label: string;
  type: "text" | "money" | "user" | "datetime";
  value: string;
  companyId?: string;
  voyageId?: string;
};

export type NotificationPayload = {
  body?: string;
  source?: string;
  details?: StoredDetail[];
};

export type NotificationAction = {
  id: string;
  label: string;
  style: "accept" | "decline";
};

export type ResolvedVia = "discord" | "web" | "system";

export type KindContext = {
  guildId: string;
  notificationId: string;
  recipientUserId: string;
  subjectId: string | null;
  payload: NotificationPayload;
  action: string;
  via: ResolvedVia;
  now: string;
  attestation?: Attestation;
};

export type KindHandler = {
  actions(resolution: string | null): NotificationAction[];
  outcomeLabel(resolution: string): string;
  apply?(ctx: KindContext): { resolution: string };
  expire?(ctx: KindContext): boolean;
};
