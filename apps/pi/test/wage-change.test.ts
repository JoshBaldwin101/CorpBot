import { afterEach, describe, expect, it } from "vitest";
import { GUILD_A, USER_A, USER_B, person, primeWork, tempApp } from "./helpers.js";

const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function open() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 0, 0);
  return app;
}

function found(app: ReturnType<typeof open>, name = "Wage Co") {
  const company = app.services.companies.create({
    guildId: GUILD_A,
    founder: person(USER_A, "ada"),
    name,
    idempotencyKey: `found-${name}`,
  });
  app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: name, idempotencyKey: `join-${name}` });
  return company;
}

function notices(app: ReturnType<typeof open>, userId: string) {
  return app.services.notifications.list({ guildId: GUILD_A, userId }).notifications.filter((item) => item.kind === "wage_changed");
}

describe("wage change notifications", () => {
  it("notifies the employee after a persisted wage change and includes the corporation and amounts", () => {
    const app = open();
    const company = found(app);
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 50 });
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 25 });
    const employee = notices(app, USER_B);
    expect(employee).toHaveLength(2);
    const raised = employee.find((item) => item.summary.includes("from 0 CR to 50 CR"));
    const cut = employee.find((item) => item.summary.includes("from 50 CR to 25 CR"));
    expect(cut?.interactive).toBe(false);
    expect(cut?.actions).toEqual([]);
    expect(cut?.summary).toBe("Your daily wage at Wage Co changed from 50 CR to 25 CR (-50%).");
    expect(cut?.details.find((detail) => detail.label === "Corporation")?.display).toBe("Wage Co");
    expect(cut?.details.find((detail) => detail.label === "Previous daily wage")?.display).toBe("50 CR");
    expect(cut?.details.find((detail) => detail.label === "New daily wage")?.display).toBe("25 CR");
    expect(cut?.details.find((detail) => detail.label === "Change")?.display).toBe("-50%");
    expect(raised?.summary).toBe("Your daily wage at Wage Co changed from 0 CR to 50 CR (+50 CR).");
    expect(raised?.details.find((detail) => detail.label === "Change")?.display).toBe("+50 CR");
    expect(
      (app.sqlite.prepare("SELECT status FROM notification_deliveries WHERE guild_id = ? AND notification_id = ?").get(GUILD_A, cut?.id) as { status: string })
        .status,
    ).toBe("pending");
    expect(notices(app, USER_A)).toEqual([]);
  });

  it("does not notify when the wage is unchanged, the save fails, or the CEO changes their own wage", () => {
    const app = open();
    const company = found(app, "Quiet Co");
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_A, wage: 12 });
    expect(notices(app, USER_A)).toEqual([]);
    expect((app.sqlite.prepare("SELECT wage FROM company_memberships WHERE company_id = ? AND user_id = ? AND status = 'active'").get(company.companyId, USER_A) as { wage: number }).wage).toBe(12);

    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 8 });
    expect(notices(app, USER_B)).toHaveLength(1);
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 8 });
    expect(notices(app, USER_B)).toHaveLength(1);

    expect(() =>
      app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: "200000000000000009", wage: 3 }),
    ).toThrow(/not in this corporation/);
    expect(notices(app, USER_B)).toHaveLength(1);
    expect(() => app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_B, companyId: company.companyId, userId: USER_B, wage: 4 })).toThrow(
      /chief executive/,
    );
    expect((app.sqlite.prepare("SELECT wage FROM company_memberships WHERE company_id = ? AND user_id = ? AND status = 'active'").get(company.companyId, USER_B) as { wage: number }).wage).toBe(8);
    expect(notices(app, USER_B)).toHaveLength(1);
  });
});
