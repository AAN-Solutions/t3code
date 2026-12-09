import { createFileRoute } from "@tanstack/react-router";

import { PrInboxPage } from "../components/prInbox/PrInboxPage";

export const Route = createFileRoute("/_chat/bandeja")({
  component: PrInboxPage,
});
