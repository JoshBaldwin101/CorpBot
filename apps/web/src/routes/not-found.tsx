import { useLocation } from "react-router";
import { ErrorPage } from "../components/ErrorPage";
import { errorPageHome } from "../lib/error-page";

export function NotFound({ home }: { home?: string }) {
  const location = useLocation();
  return <ErrorPage kind="not-found" home={home ?? errorPageHome(location.pathname)} />;
}
