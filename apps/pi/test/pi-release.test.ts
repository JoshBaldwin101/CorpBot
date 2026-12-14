import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const script = readFileSync(new URL("../../../deploy/pi-release.sh", import.meta.url), "utf8");

describe("production deploy command sync", () => {
  it("registers global commands from the private env file on a new release and on a rerun", () => {
    expect(script).toContain("corepack pnpm --filter @corpbot/pi bot:register");
    expect(script).toContain('export CORPBOT_ENV_FILE="$env_file"');
    expect(script).toContain("export REGISTER_SCOPE=global");
    expect(script).toContain("unset REGISTER_GUILD_ID");
    expect(script).toContain("env_file=/etc/corpbot/corpbot.env");
    expect(script).toContain("expected 0600");
    expect(script).not.toMatch(/^\s*(source|\.)\s+/m);
    expect(script.match(/register_discord_commands /g)).toHaveLength(2);
    expect(script).toContain("Revision $revision is already deployed, but CorpBot is not ready.");
    expect(script).toContain("CorpBot $revision is in service, but Discord command registration failed.");
    expect(script).toContain("if [[ $switched == true && $healthy != true ]]; then");
    expect(script).toContain("Deployment failed. Restoring $previous.");
    expect(script).toContain("Not rolling back: previous build generation");
    expect(script).toContain("is not compatible with the current database. Not switching.");
    expect(script).toContain("src/cli/compat.ts preflight");
    expect(script).toContain("src/cli/migrate.ts");
    expect(script).toContain("Stopping CorpBot before migration.");
    expect(script).toContain("Migration failed. Starting the previous release without switching.");
    expect(script).toContain("Not enough free disk for a pre-migration backup");
    expect(script).toContain("Pre-migration backup:");
    expect(script.indexOf("src/cli/migrate.ts")).toBeLessThan(script.indexOf("switched=true"));
    expect(script.indexOf("systemctl stop")).toBeLessThan(script.indexOf("src/cli/migrate.ts"));
  });
});
