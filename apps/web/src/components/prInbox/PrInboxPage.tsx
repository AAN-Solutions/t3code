/* oxlint-disable t3code/no-untranslated-copy -- es-DO copy for one owner (AAN); this fork never ships upstream, so it skips the translation catalog. */
import * as Cause from "effect/Cause";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { visibleThreadPullRequests } from "@t3tools/client-runtime/thread-pull-requests";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  CheckIcon,
  ExternalLinkIcon,
  LoaderIcon,
  MessageCircleQuestionIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { SidebarInset } from "~/components/ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects, useQuietThreadShell, useQuietThreadShells } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";

import { localJobCommand, readCachedFile } from "./localJob";
import { type ActionStatus, ExternalLink, HandlerBadge, PrDetail } from "./PrInboxDetail";
import {
  ACTION_HINT,
  ACTION_LABEL,
  type FactoryConfig,
  failureHint,
  GROUP_LABEL,
  GROUP_ORDER,
  type InboxAction,
  type InboxGroup,
  type InboxPr,
  type RawPr,
  actionScript,
  ageLabel,
  classify,
  detailsScript,
  parseNdjson,
  searchScript,
} from "./prInboxData";

interface InboxState {
  readonly items: readonly InboxPr[];
  readonly loadedAt: number;
}

/** The last result this session showed: a return to the page paints it at once. */
let cachedState: InboxState | null = null;
/** One refresh at a time across mounts: a remount must not start a second gh run. */
let refreshInFlight = false;
const SEARCH_CACHE = "last-search.ndjson";
const DETAILS_CACHE = "last-details.ndjson";
const AUTO_REFRESH_MS = 3 * 60_000;

type DetailsRow = {
  kind: string;
  repo?: string;
  number?: number;
  files?: string[];
};

function buildState(searchText: string, detailsText: string | null): InboxState {
  const rows = parseNdjson<Omit<RawPr, "kind"> & { kind?: string; at?: string; config?: string }>(
    searchText,
  );
  const stamp = rows.find((row) => row.kind === "stamp")?.at;
  const seen = new Set<string>();
  const prs: RawPr[] = [];
  for (const row of rows) {
    // A repo with two pages of PRs prints its issues twice.
    if (typeof row.number !== "number" || seen.has(row.url)) continue;
    seen.add(row.url);
    const { kind: rowKind, at: _at, config: _config, ...fields } = row;
    prs.push(
      rowKind === "issue"
        ? {
            ...fields,
            kind: "issue",
            isDraft: false,
            mergeable: "UNKNOWN",
            reviewDecision: null,
            ownerApproved: false,
            ci: null,
            red: [],
            novedad: null,
          }
        : fields,
    );
  }
  const configs = new Map<string, FactoryConfig | null>();
  for (const row of rows) {
    if (row.kind !== "factory" || !row.config) continue;
    try {
      configs.set(row.repo, JSON.parse(row.config) as FactoryConfig);
    } catch {
      configs.set(row.repo, {});
    }
  }
  const files = new Map<string, readonly string[]>();
  for (const row of parseNdjson<DetailsRow>(detailsText ?? "")) {
    if (row.kind === "files" && row.repo && row.number) {
      files.set(`${row.repo}#${row.number}`, row.files ?? []);
    }
  }
  const items = prs
    .map((pr) =>
      classify(pr, configs.get(pr.repo) ?? null, files.get(`${pr.repo}#${pr.number}`) ?? null),
    )
    .filter((item): item is InboxPr => item !== null)
    .toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return { items, loadedAt: stamp ? Date.parse(stamp) : Date.now() };
}

function failureText(cause: unknown): string {
  const error = Cause.squash(cause as Cause.Cause<unknown>);
  return error instanceof Error
    ? `${error.name}: ${error.message}`
    : (JSON.stringify(error, null, 1)?.slice(0, 800) ?? "error desconocido");
}

function useInboxData() {
  const environmentId = usePrimaryEnvironmentId();
  const runJob = useAtomCommand(localJobCommand, { label: "PR inbox", reportFailure: false });
  const readCache = useAtomCommand(readCachedFile, {
    label: "PR inbox cache",
    reportFailure: false,
  });
  const [state, setState] = useState<InboxState | null>(cachedState);
  const [refreshing, setRefreshing] = useState(false);
  /** "al día hace X" needs a clock; render must not read Date.now() itself. */
  const [clock, setClock] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    if (environmentId === null || refreshInFlight) return;
    refreshInFlight = true;
    setRefreshing(true);
    setError(null);
    try {
      const search = await runJob({ environmentId, script: searchScript(), cacheAs: SEARCH_CACHE });
      if (search._tag !== "Success") {
        throw new Error(`No se pudo correr gh en esta PC. ${failureText(search.cause)}`);
      }
      if (search.value.exitCode !== 0) throw new Error(search.value.stderr || "gh falló.");
      // Paint the PRs now; the factory configs and changed files only refine the reasons.
      const previousDetails = await readCache({ environmentId, name: DETAILS_CACHE });
      cachedState = buildState(
        search.value.stdout,
        previousDetails._tag === "Success" ? previousDetails.value : null,
      );
      setState(cachedState);

      const prs = parseNdjson<RawPr>(search.value.stdout).filter(
        (pr) => typeof pr.number === "number",
      );
      const reviewPrs = prs.filter(
        (pr) => pr.kind !== "issue" && pr.labels?.includes("needs-human-review"),
      );
      const details = await runJob({
        environmentId,
        script: detailsScript(reviewPrs),
        cacheAs: DETAILS_CACHE,
      });
      if (details._tag === "Success") {
        cachedState = buildState(search.value.stdout, details.value.stdout);
        setState(cachedState);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      refreshInFlight = false;
      setRefreshing(false);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the list in step with GitHub while mounted: reads the saved list, starts a background gh run and owns the 3-minute timer.
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    void (async () => {
      // 1. The last saved result, straight from disk: no terminal, no network.
      if (cachedState === null) {
        const [search, details] = await Promise.all([
          readCache({ environmentId, name: SEARCH_CACHE }),
          readCache({ environmentId, name: DETAILS_CACHE }),
        ]);
        if (!cancelled && search._tag === "Success" && search.value) {
          cachedState = buildState(search.value, details._tag === "Success" ? details.value : null);
          setState(cachedState);
        }
      }
      // 2. Then a fresh read in the background, unless the shown one is under 3 minutes old.
      if (
        !cancelled &&
        (cachedState === null || Date.now() - cachedState.loadedAt > AUTO_REFRESH_MS)
      ) {
        void refresh();
      }
    })();
    const timer = window.setInterval(() => void refresh(), AUTO_REFRESH_MS);
    const clockTimer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearInterval(clockTimer);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refresh and readCache are new on every render; the run is keyed on the environment only.
  }, [environmentId]);

  return { state, refreshing, error, refresh, clock };
}

/** Clicks survive a remount; the next refresh shows GitHub's state. */
const actionStatusByUrl = new Map<string, ActionStatus>();

/** One gh read after a run of clicks, not one per click: each click pushes the read back. */
let actionRefreshTimer: number | undefined;
const ACTION_REFRESH_DELAY_MS = 8000;

function scheduleActionRefresh(refresh: () => void) {
  window.clearTimeout(actionRefreshTimer);
  // GitHub takes a moment to show the new state everywhere.
  actionRefreshTimer = window.setTimeout(refresh, ACTION_REFRESH_DELAY_MS);
}

const ALL_REPOS = "__all__";

/** The tab, repo and PR on screen: a return from a thread or a refresh keeps them. */
const viewMemory: {
  group: InboxGroup | null;
  repo: string;
  selectedUrl: string | null;
  shownUrl: string | null;
} = { group: null, repo: ALL_REPOS, selectedUrl: null, shownUrl: null };

function rememberView(patch: Partial<typeof viewMemory>) {
  Object.assign(viewMemory, patch);
}

interface DoneEntry {
  readonly url: string;
  readonly repo: string;
  readonly number: number;
  readonly headline: string;
  readonly action: InboxAction;
  readonly at: number;
}

const doneKey = () => `aan-pr-inbox:done:${new Date().toISOString().slice(0, 10)}`;

function readDoneToday(): DoneEntry[] {
  try {
    const raw = window.localStorage.getItem(doneKey());
    return raw ? (JSON.parse(raw) as DoneEntry[]) : [];
  } catch {
    return [];
  }
}

function writeDoneToday(entries: readonly DoneEntry[]) {
  try {
    window.localStorage.setItem(doneKey(), JSON.stringify(entries.slice(-200)));
  } catch {
    // A private window or blocked storage: the list lives for this session only.
  }
}

function useActions(onChanged: () => void) {
  const environmentId = usePrimaryEnvironmentId();
  const runJob = useAtomCommand(localJobCommand, {
    label: "PR inbox action",
    reportFailure: false,
  });
  const [, setVersion] = useState(0);
  const [doneToday, setDoneToday] = useState<DoneEntry[]>(readDoneToday);
  const bump = () => setVersion((value) => value + 1);

  /** Runs one action; true when GitHub accepted it. */
  const run = async (pr: InboxPr, action: InboxAction, reason?: string): Promise<boolean> => {
    if (environmentId === null) return false;
    if (actionStatusByUrl.get(pr.url)?.phase === "running") return false;
    let script: string;
    try {
      script = actionScript(action, pr, reason);
    } catch (cause) {
      actionStatusByUrl.set(pr.url, {
        phase: "failed",
        action,
        output: cause instanceof Error ? cause.message : String(cause),
      });
      bump();
      return false;
    }
    actionStatusByUrl.set(pr.url, { phase: "running", action });
    bump();
    const result = await runJob({ environmentId, script });
    const ok = result._tag === "Success" && result.value.exitCode === 0;
    if (ok) {
      actionStatusByUrl.set(pr.url, {
        phase: "done",
        action,
        output: (result.value.stdout || result.value.stderr).trim(),
      });
      const entry: DoneEntry = {
        url: pr.url,
        repo: pr.repo,
        number: pr.number,
        headline: pr.headline,
        action,
        at: Date.now(),
      };
      setDoneToday((current) => {
        const next = [...current.filter((item) => item.url !== pr.url), entry];
        writeDoneToday(next);
        return next;
      });
    } else {
      actionStatusByUrl.set(pr.url, {
        phase: "failed",
        action,
        output:
          result._tag === "Success"
            ? (
                result.value.stderr ||
                result.value.stdout ||
                `código ${result.value.exitCode}`
              ).trim()
            : failureText(result.cause),
      });
    }
    bump();
    return ok;
  };

  /** One action on many PRs, one after another; refreshes once at the end. */
  const runMany = async (prs: readonly InboxPr[], action: InboxAction) => {
    for (const pr of prs) await run(pr, action);
    scheduleActionRefresh(onChanged);
  };

  return {
    run: async (pr: InboxPr, action: InboxAction, reason?: string) => {
      const ok = await run(pr, action, reason);
      if (ok) scheduleActionRefresh(onChanged);
      return ok;
    },
    runMany,
    statusOf: (pr: InboxPr) => actionStatusByUrl.get(pr.url) ?? null,
    doneToday,
  };
}

const repoName = (nameWithOwner: string) =>
  (nameWithOwner.split("/")[1] ?? nameWithOwner).toLowerCase();
const prKey = (nameWithOwner: string, number: number) => `${repoName(nameWithOwner)}#${number}`;

const MONOGRAM_TONES = [
  "bg-sky-500/20 text-sky-600 dark:text-sky-300",
  "bg-emerald-500/20 text-emerald-600 dark:text-emerald-300",
  "bg-amber-500/20 text-amber-700 dark:text-amber-300",
  "bg-rose-500/20 text-rose-600 dark:text-rose-300",
  "bg-violet-500/20 text-violet-600 dark:text-violet-300",
  "bg-teal-500/20 text-teal-600 dark:text-teal-300",
];

/** The repo's T3 project (icon and color), matched by repo name: repos moved from AngelDuran23 to AAN-Solutions. */
function useRepoProjects() {
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  return (nameWithOwner: string) => {
    const name = repoName(nameWithOwner);
    return (
      projects.find((project) => project.repositoryIdentity?.name?.toLowerCase() === name) ?? null
    );
  };
}

function RepoAvatar({
  repo,
  projectOf,
  className,
}: {
  repo: string;
  projectOf: ReturnType<typeof useRepoProjects>;
  className?: string;
}) {
  const project = projectOf(repo);
  if (project)
    return <ProjectFavicon project={project} className={cn("size-4 shrink-0", className)} />;
  const name = repoName(repo);
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (
    <span
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-2xs font-bold uppercase",
        MONOGRAM_TONES[hash % MONOGRAM_TONES.length],
        className,
      )}
      aria-hidden
    >
      {name.slice(0, 1)}
    </span>
  );
}

function PrRow({
  pr,
  now,
  selected,
  status,
  projectOf,
  onSelect,
}: {
  pr: InboxPr;
  now: number;
  selected: boolean;
  status: ActionStatus | null;
  projectOf: ReturnType<typeof useRepoProjects>;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex w-full flex-col gap-0.5 border-b px-3 py-2 text-left last:border-b-0 hover:bg-accent",
        selected && "bg-accent text-accent-foreground",
      )}
    >
      <span className="flex items-center gap-1.5 font-mono text-2xs text-muted-foreground">
        <RepoAvatar repo={pr.repo} projectOf={projectOf} />
        <span className="truncate">
          {repoName(pr.repo)}#{pr.number} · {ageLabel(pr.createdAt, now)}
        </span>
        {status?.phase === "running" ? <LoaderIcon className="size-3 animate-spin" /> : null}
        {status?.phase === "done" ? <CheckIcon className="size-3 text-success" /> : null}
        {pr.group === "rojo" || pr.group === "limite" ? (
          <span className="ml-auto">
            <HandlerBadge pr={pr} compact />
          </span>
        ) : null}
      </span>
      <span className="truncate text-sm font-medium">{pr.headline}</span>
    </button>
  );
}

interface WaitingThread {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly why: string;
  readonly at: string;
}

/** T3 threads, on every connected environment, that wait on the owner: a question, an approval or a plan. */
function useWaitingThreads(): readonly WaitingThread[] {
  const threads = useQuietThreadShells();
  return threads
    .filter(
      (thread) =>
        thread.archivedAt === null &&
        (thread.hasPendingUserInput ||
          thread.hasPendingApprovals ||
          thread.hasActionableProposedPlan),
    )
    .map((thread) => ({
      ref: scopeThreadRef(thread.environmentId, thread.id),
      title: thread.title,
      why: thread.hasPendingUserInput
        ? "Te hace una pregunta"
        : thread.hasPendingApprovals
          ? "Espera tu aprobación"
          : "Tiene un plan para aprobar",
      at: thread.pendingUserInputAt ?? thread.updatedAt,
    }))
    .toSorted((a, b) => a.at.localeCompare(b.at));
}

function WaitingThreadRow({ thread, now }: { thread: WaitingThread; now: number }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(thread.ref),
        })
      }
      className="flex w-full flex-col gap-0.5 border-b px-3 py-2 text-left hover:bg-accent"
    >
      <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <MessageCircleQuestionIcon className="size-3.5 text-warning" />
        <span>Hilo de T3 · {thread.why}</span>
        <span className="ml-auto">{ageLabel(thread.at, now)}</span>
      </span>
      <span className="truncate text-sm font-medium">{thread.title} ↗</span>
    </button>
  );
}

function InboxView({
  items,
  now,
  onChanged,
  threadKeys,
  threadOutside,
  onClearThread,
}: {
  items: readonly InboxPr[];
  now: number;
  onChanged: () => void;
  /** Set when opened from a thread: only these PRs show. */
  threadKeys: ReadonlySet<string> | null;
  /** The thread's PRs that do not wait on the owner (merged, closed or moving). */
  threadOutside: readonly { url: string; label: string; state: string }[];
  onClearThread: () => void;
}) {
  const { run, runMany, statusOf, doneToday } = useActions(onChanged);
  const projectOf = useRepoProjects();
  const [group, setGroupState] = useState<InboxGroup | null>(viewMemory.group);
  const [repo, setRepoState] = useState<string>(viewMemory.repo);
  const [selectedUrl, setSelectedUrlState] = useState<string | null>(viewMemory.selectedUrl);
  const setGroup = (value: InboxGroup | null) => {
    rememberView({ group: value });
    setGroupState(value);
  };
  const setRepo = (value: string) => {
    rememberView({ repo: value });
    setRepoState(value);
  };
  const setSelectedUrl = (value: string | null) => {
    rememberView({ selectedUrl: value, shownUrl: value });
    setSelectedUrlState(value);
  };
  const [showDone, setShowDone] = useState(false);
  const [bulkRunning, setBulkRunning] = useState(false);

  // Acted on this session: hidden until GitHub shows the new state (the next refresh).
  const doneUrls = new Set(doneToday.filter((entry) => entry.at > now).map((entry) => entry.url));
  const scoped = items.filter(
    (item) =>
      !doneUrls.has(item.url) &&
      (threadKeys === null || threadKeys.has(prKey(item.repo, item.number))) &&
      (repo === ALL_REPOS || item.repo === repo),
  );
  const repos = [...new Set(items.map((item) => item.repo))].toSorted((a, b) =>
    repoName(a).localeCompare(repoName(b)),
  );
  const waitingThreads = useWaitingThreads();
  const groupCount = (candidate: InboxGroup) =>
    scoped.filter((item) => item.group === candidate).length +
    (candidate === "responder" && repo === ALL_REPOS ? waitingThreads.length : 0);
  const activeGroup =
    threadKeys !== null
      ? null
      : (group ?? GROUP_ORDER.find((candidate) => groupCount(candidate) > 0) ?? "aprobar");
  const visible =
    activeGroup === null ? scoped : scoped.filter((item) => item.group === activeGroup);
  // With no click yet, the PR on screen stays on screen when a refresh reorders the list.
  const selected =
    visible.find((item) => item.url === (selectedUrl ?? viewMemory.shownUrl)) ?? visible[0] ?? null;
  const selectedOnScreen = selected?.url ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the PR on screen outside React state, so the next refresh or remount shows the same one; it sets no state.
  useEffect(() => {
    rememberView({ shownUrl: selectedOnScreen });
  }, [selectedOnScreen]);

  // CI en rojo and Límite: one section per failing check, owner-less PRs counted.
  const byFailure = new Map<string, InboxPr[]>();
  for (const item of visible) {
    const failure = item.failure ?? "sin check";
    byFailure.set(failure, [...(byFailure.get(failure) ?? []), item]);
  }
  const sections: ReadonlyArray<readonly [string | null, readonly InboxPr[]]> =
    activeGroup === "rojo" || activeGroup === "limite"
      ? [...byFailure.entries()].toSorted((a, b) => b[1].length - a[1].length)
      : [[null, visible]];

  const actOn = async (pr: InboxPr, action: InboxAction, reason?: string) => {
    const index = visible.findIndex((item) => item.url === pr.url);
    const ok = await run(pr, action, reason);
    // Jump to the next PR in the list, so a queue clears click by click.
    if (ok) setSelectedUrl(visible[index + 1]?.url ?? visible[index - 1]?.url ?? null);
  };

  const bulk = async (prs: readonly InboxPr[], action: InboxAction) => {
    setBulkRunning(true);
    try {
      await runMany(prs, action);
    } finally {
      setBulkRunning(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {threadKeys !== null ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-info/40 bg-info/10 px-3 py-2 text-sm">
          <span>
            PRs de este hilo: {scoped.length} esperan por ti
            {threadOutside.length > 0 ? `, ${threadOutside.length} no` : ""}.
          </span>
          <Button size="xs" variant="outline" onClick={onClearThread}>
            Ver todo
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {GROUP_ORDER.map((candidate) => {
            const count = groupCount(candidate);
            return (
              <Button
                key={candidate}
                size="xs"
                variant={candidate === activeGroup ? "default" : "outline"}
                onClick={() => {
                  setGroup(candidate);
                  setSelectedUrl(null);
                }}
              >
                {GROUP_LABEL[candidate]} {count}
              </Button>
            );
          })}
          <div className="ml-auto min-w-48">
            <Select
              value={repo}
              items={{
                [ALL_REPOS]: "Todos los repos",
                ...Object.fromEntries(repos.map((name) => [name, repoName(name)])),
              }}
              onValueChange={(value) => {
                setRepo(typeof value === "string" ? value : ALL_REPOS);
                setSelectedUrl(null);
              }}
            >
              <SelectTrigger size="xs" aria-label="Repo">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ALL_REPOS}>Todos los repos ({items.length})</SelectItem>
                {repos.map((name) => (
                  <SelectItem key={name} value={name}>
                    <span className="flex items-center gap-1.5">
                      <RepoAvatar repo={name} projectOf={projectOf} />
                      {repoName(name)} ({items.filter((item) => item.repo === name).length})
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>
      )}

      <div className="grid min-h-[28rem] grid-cols-1 gap-3 @3xl/pr-inbox:grid-cols-[minmax(0,24rem)_1fr]">
        <div className="flex flex-col gap-2">
          <div className="flex max-h-[70vh] flex-col overflow-y-auto rounded-lg border">
            {activeGroup === "responder" && repo === ALL_REPOS && waitingThreads.length > 0 ? (
              <div>
                <div className="sticky top-0 z-10 border-b bg-muted/80 px-3 py-1.5 text-xs font-semibold backdrop-blur">
                  Hilos de T3 que esperan tu respuesta {waitingThreads.length}
                </div>
                {waitingThreads.map((thread) => (
                  <WaitingThreadRow
                    key={`${thread.ref.environmentId}:${thread.ref.threadId}`}
                    thread={thread}
                    now={now}
                  />
                ))}
                {visible.length > 0 ? (
                  <div className="sticky top-0 z-10 border-b bg-muted/80 px-3 py-1.5 text-xs font-semibold backdrop-blur">
                    La fábrica pregunta {visible.length}
                  </div>
                ) : null}
              </div>
            ) : null}
            {sections.map(([failure, sectionItems]) => {
              const ownerless = sectionItems.filter(
                (item) => item.handler === "nadie" && item.factory,
              );
              const bulkAction: InboxAction = activeGroup === "limite" ? "reintentar" : "devolver";
              return (
                <div key={failure ?? "all"}>
                  {failure !== null ? (
                    <div className="sticky top-0 z-10 flex flex-col gap-1 border-b bg-muted/80 px-3 py-2 backdrop-blur">
                      <div className="flex items-center gap-2 text-xs font-semibold">
                        <span className="truncate">{failure}</span>
                        <span className="text-muted-foreground">{sectionItems.length}</span>
                        {ownerless.length > 0 ? (
                          <Button
                            size="xs"
                            variant="outline"
                            className="ml-auto"
                            disabled={bulkRunning}
                            title={ACTION_HINT[bulkAction]}
                            onClick={() => void bulk(ownerless, bulkAction)}
                          >
                            {bulkRunning ? <LoaderIcon className="size-3 animate-spin" /> : null}
                            {ACTION_LABEL[bulkAction]} {ownerless.length} sin dueño
                          </Button>
                        ) : null}
                      </div>
                      <span className="text-2xs font-normal text-muted-foreground">
                        {failureHint(failure)}
                      </span>
                    </div>
                  ) : null}
                  {sectionItems.map((pr) => (
                    <PrRow
                      key={pr.url}
                      pr={pr}
                      now={now}
                      selected={selected?.url === pr.url}
                      status={statusOf(pr)}
                      projectOf={projectOf}
                      onSelect={() => setSelectedUrl(pr.url)}
                    />
                  ))}
                </div>
              );
            })}
            {visible.length === 0 ? (
              <div className="p-3 text-sm text-muted-foreground">Nada en este grupo.</div>
            ) : null}
            {threadOutside.map((outside) => (
              <ExternalLink
                key={outside.url}
                href={outside.url}
                className="flex flex-col gap-0.5 border-t px-3 py-2 text-sm text-muted-foreground"
              >
                <span className="font-mono text-2xs">{outside.state}</span>
                <span className="truncate">{outside.label} ↗</span>
              </ExternalLink>
            ))}
          </div>

          {doneToday.length > 0 ? (
            <div className="rounded-lg border">
              <button
                type="button"
                className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-semibold"
                onClick={() => setShowDone((value) => !value)}
              >
                <span>Hecho hoy {doneToday.length}</span>
                <span className="text-muted-foreground">{showDone ? "Ocultar" : "Ver"}</span>
              </button>
              {showDone ? (
                <div className="flex flex-col border-t">
                  {doneToday.toReversed().map((entry) => (
                    <ExternalLink
                      key={entry.url}
                      href={entry.url}
                      className="flex items-center gap-1.5 border-b px-3 py-1.5 text-xs last:border-b-0"
                    >
                      <CheckIcon className="size-3 text-success" />
                      <RepoAvatar repo={entry.repo} projectOf={projectOf} />
                      <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                        {repoName(entry.repo)}#{entry.number}
                      </span>
                      <span className="truncate">{entry.headline}</span>
                      <span className="ml-auto shrink-0 text-muted-foreground">
                        {ACTION_LABEL[entry.action]}
                      </span>
                    </ExternalLink>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {selected ? (
          <PrDetail
            key={selected.url}
            pr={selected}
            now={now}
            status={statusOf(selected)}
            avatar={<RepoAvatar repo={selected.repo} projectOf={projectOf} className="size-5" />}
            onAction={(action, reason) => void actOn(selected, action, reason)}
          />
        ) : (
          <div className="rounded-lg border p-4 text-sm text-muted-foreground">
            Nada en este grupo.
          </div>
        )}
      </div>
    </div>
  );
}

/** The thread's linked PRs, when the inbox was opened from a thread's "PRs de este hilo" button. */
function useThreadFilter(items: readonly InboxPr[]) {
  const search = useSearch({ from: "/_chat/bandeja" });
  const navigate = useNavigate();
  const ref =
    search.thread && search.env
      ? scopeThreadRef(search.env as EnvironmentId, search.thread as ThreadId)
      : null;
  const thread = useQuietThreadShell(ref);
  if (ref === null)
    return { threadKeys: null, threadOutside: [], clear: () => undefined, title: null };
  const links = visibleThreadPullRequests(thread?.pullRequests ?? []);
  const waiting = new Set(items.map((item) => prKey(item.repo, item.number)));
  return {
    threadKeys: new Set(links.map((link) => prKey(link.repository, link.number))),
    threadOutside: links
      .filter((link) => !waiting.has(prKey(link.repository, link.number)))
      .map((link) => ({
        url: link.url,
        label: `${repoName(link.repository)}#${link.number} ${link.snapshot?.title ?? ""}`.trim(),
        state:
          link.snapshot?.state === "merged"
            ? "Fusionado"
            : link.snapshot?.state === "closed"
              ? "Cerrado"
              : "Abierto · no espera por ti",
      })),
    clear: () => void navigate({ to: "/bandeja", search: { thread: undefined, env: undefined } }),
    title: thread?.title ?? null,
  };
}

export function PrInboxPage() {
  const { state, refreshing, error, refresh, clock } = useInboxData();
  const now = state?.loadedAt ?? clock;
  const items = state?.items ?? [];
  const threadFilter = useThreadFilter(items);

  return (
    <SidebarInset
      {...workspaceAreaProps("issues", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="@container/pr-inbox flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel="Bandeja PR">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                Bandeja PR · {threadFilter.title ? `hilo «${threadFilter.title}»` : "espera por ti"}
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="min-w-0 flex-1" />
          <div className="flex items-center gap-2 [-webkit-app-region:no-drag]">
            <span className="text-xs text-muted-foreground">
              {state
                ? `${items.length} PRs · ${refreshing ? "actualizando…" : `al día ${ageLabel(new Date(state.loadedAt).toISOString(), clock)}`}`
                : ""}
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void refresh()}
              disabled={refreshing}
            >
              <RefreshCwIcon className={cn(refreshing && "animate-spin")} />
              Actualizar
            </Button>
          </div>
        </WorkspacePageHeader>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded" className="min-h-full gap-4 pb-10">
            {error ? (
              <div className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">
                {error}
              </div>
            ) : null}
            {!state ? (
              <div className="flex flex-col gap-2" aria-busy="true">
                <div className="text-sm text-muted-foreground">
                  Primera lectura: unos 15 segundos. Las siguientes aperturas son instantáneas.
                </div>
                {[0, 1, 2].map((row) => (
                  <div key={row} className="h-24 animate-pulse rounded-lg border bg-muted/40" />
                ))}
              </div>
            ) : (
              <InboxView
                items={items}
                now={now}
                onChanged={() => void refresh()}
                threadKeys={threadFilter.threadKeys}
                threadOutside={threadFilter.threadOutside}
                onClearThread={threadFilter.clear}
              />
            )}

            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <ExternalLinkIcon className="size-3" /> Datos y botones: gh en esta PC (AngelDuran23);
              Fusionar corre en aan-vps. La explicación sale de «## Novedad» de cada PR.
            </p>
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}
