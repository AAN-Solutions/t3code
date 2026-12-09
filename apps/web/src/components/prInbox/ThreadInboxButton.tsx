/* oxlint-disable t3code/no-untranslated-copy -- es-DO copy for one owner (AAN); this fork never ships upstream, so it skips the translation catalog. */
import type { ScopedThreadRef } from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/client-runtime/thread-pull-requests";
import { useNavigate } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useQuietThreadShell } from "~/state/entities";

/** "PRs de este hilo": opens the Bandeja PR filtered to the PRs this thread created or links. */
export function ThreadInboxButton({ threadRef }: { threadRef: ScopedThreadRef }) {
  const navigate = useNavigate();
  const thread = useQuietThreadShell(threadRef);
  const links = visibleThreadPullRequests(thread?.pullRequests ?? []);
  if (links.length === 0) return null;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="xs"
          variant="ghost"
          className="shrink-0 [-webkit-app-region:no-drag]"
          aria-label="PRs de este hilo"
          onClick={() =>
            void navigate({
              to: "/bandeja",
              search: { thread: threadRef.threadId, env: threadRef.environmentId },
            })
          }
        />
      }
      label="Abrir la Bandeja PR con solo los PRs de este hilo"
    >
      <InboxIcon aria-hidden />
      <span>PRs {links.length}</span>
    </SharedTooltipTrigger>
  );
}
