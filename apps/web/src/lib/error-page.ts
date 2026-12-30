export type ErrorPageKind = "not-found" | "unavailable" | "failed";

export type ErrorPageCopy = {
  code: string | null;
  title: string;
  detail: string;
  documentTitle: string;
  action: string;
};

export function errorPageCopy(kind: ErrorPageKind): ErrorPageCopy {
  if (kind === "not-found") {
    return {
      code: "404",
      title: "Page not found",
      detail: "The page you're looking for doesn't exist.",
      documentTitle: "Page not found · CorpBot",
      action: "Return to CorpBot",
    };
  }
  if (kind === "unavailable") {
    return {
      code: null,
      title: "Server unavailable",
      detail: "This server isn't available.",
      documentTitle: "Server unavailable · CorpBot",
      action: "Return to CorpBot",
    };
  }
  return {
    code: null,
    title: "Something went wrong",
    detail: "The page could not be loaded. Nothing was changed.",
    documentTitle: "Something went wrong · CorpBot",
    action: "Return to CorpBot",
  };
}

export function errorPageHome(pathname: string): string {
  return pathname === "/app" || pathname.startsWith("/app/") ? "/app" : "/";
}
