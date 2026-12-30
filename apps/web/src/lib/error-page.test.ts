import { describe, expect, it } from "vitest";
import { errorPageCopy, errorPageHome } from "./error-page.js";

describe("error page copy", () => {
  it("uses the standalone titles for each failure", () => {
    expect(errorPageCopy("not-found")).toMatchObject({
      code: "404",
      title: "Page not found",
      detail: "The page you're looking for doesn't exist.",
    });
    expect(errorPageCopy("unavailable").title).toBe("Server unavailable");
    expect(errorPageCopy("failed").title).toBe("Something went wrong");
  });

  it("returns people to a valid CorpBot destination", () => {
    expect(errorPageHome("/missing")).toBe("/");
    expect(errorPageHome("/app/not-a-server")).toBe("/app");
    expect(errorPageHome("/app")).toBe("/app");
  });
});
