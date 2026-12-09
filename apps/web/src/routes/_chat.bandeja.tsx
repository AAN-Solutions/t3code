import { createFileRoute } from "@tanstack/react-router";

import { PrInboxPage } from "../components/prInbox/PrInboxPage";

/** `thread` + `env`: opened from a thread's "PRs de este hilo" button; only that thread's PRs show. */
export type PrInboxSearch = { thread?: string | undefined; env?: string | undefined };

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : undefined;

export const Route = createFileRoute("/_chat/bandeja")({
  // Return every key, even undefined, so a parent's raw search values do not carry through.
  validateSearch: (raw: Record<string, unknown>): PrInboxSearch => ({
    thread: text(raw.thread),
    env: text(raw.env),
  }),
  component: PrInboxPage,
});
