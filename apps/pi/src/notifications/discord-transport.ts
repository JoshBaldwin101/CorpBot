import type { Client, Message } from "discord.js";
import type { DmTransport, ListedDm } from "./delivery.js";

export function createDiscordTransport(client: Client): DmTransport {
  return {
    get botUserId() {
      return client.user?.id ?? "";
    },
    async openChannel(userId) {
      const user = await client.users.fetch(userId);
      const channel = await user.createDM();
      return channel.id;
    },
    async listRecent(channelId) {
      const channel = await client.channels.fetch(channelId);
      if (!channel || !channel.isDMBased() || !("messages" in channel)) return [];
      const fetched = await channel.messages.fetch({ limit: 50 });
      return [...fetched.values()].map(listed);
    },
    async send(channelId, body, nonce) {
      const channel = await client.channels.fetch(channelId);
      if (!channel || !channel.isDMBased() || !channel.isSendable()) throw new Error("That direct message is not open.");
      const sent = await channel.send({
        embeds: body.embeds,
        components: body.components,
        nonce,
        enforceNonce: true,
        allowedMentions: { parse: [] },
      });
      return sent.id;
    },
    async edit(channelId, messageId, body) {
      const channel = await client.channels.fetch(channelId);
      if (!channel || !channel.isDMBased() || !("messages" in channel)) throw new Error("That direct message is not open.");
      const message = await channel.messages.fetch(messageId);
      await message.edit({ embeds: body.embeds, components: body.components, allowedMentions: { parse: [] } });
    },
  };
}

function listed(message: Message): ListedDm {
  return {
    id: message.id,
    authorId: message.author.id,
    embeds: message.embeds.map((embed) => embed.toJSON()),
    components: message.components.map((row) => row.toJSON()) as ListedDm["components"],
  };
}
