/**
 * Shown for any address inside the app that matches no page, so a mistyped
 * or outdated link says so instead of silently landing somewhere else.
 */

import { Link, useLocation } from "react-router-dom";
import { MapPinOff } from "lucide-react";
import { EmptyState, Page, buttonClasses } from "@components/ui";

export function NotFoundPage() {
  const location = useLocation();
  return (
    <Page>
      <EmptyState
        icon={MapPinOff}
        title="Page not found"
        description={`Nothing lives at ${location.pathname}. The link may be out of date.`}
        action={
          <Link to="/" className={buttonClasses("secondary", "md")}>
            Go to the start page
          </Link>
        }
      />
    </Page>
  );
}
