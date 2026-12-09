/* oxlint-disable t3code/no-untranslated-copy -- es-DO copy for one owner (AAN); this fork never ships upstream, so it skips the translation catalog. */
import * as Cause from "effect/Cause";
import { CheckIcon, ExternalLinkIcon, LoaderIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";

import { localJobCommand, readCachedFile } from "./localJob";
import {
  ACTION_HINT,
  ACTION_LABEL,
  type FactoryConfig,
  GROUP_ACTIONS,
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
  const rows = parseNdjson<RawPr & { kind?: string; at?: string; config?: string }>(searchText);
  const stamp = rows.find((row) => row.kind === "stamp")?.at;
  const prs = rows.filter((row) => typeof row.number === "number");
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
      const reviewPrs = prs.filter((pr) => pr.labels.includes("needs-human-review"));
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

function ExternalLink({
  href,
  children,
  className,
}: {
  href: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn("underline-offset-2 hover:underline", className)}
    >
      {children}
    </a>
  );
}

function CiBadge({ pr }: { pr: InboxPr }) {
  const red = pr.ci === "FAILURE" || pr.ci === "ERROR";
  const tone =
    pr.ci === "SUCCESS" ? "text-success" : red ? "text-destructive" : "text-muted-foreground";
  const label =
    pr.ci === "SUCCESS"
      ? "CI verde"
      : red
        ? "CI en rojo"
        : pr.ci === null
          ? "Sin CI"
          : "CI corriendo";
  return <span className={tone}>{label}</span>;
}

/** What happened to a PR after the owner's click, kept until the next refresh drops or moves it. */
type ActionStatus =
  | { readonly phase: "running"; readonly action: InboxAction }
  | { readonly phase: "done"; readonly action: InboxAction; readonly output: string }
  | { readonly phase: "failed"; readonly action: InboxAction; readonly output: string };

/** Clicks survive a remount; the next refresh shows GitHub's state. */
const actionStatusByUrl = new Map<string, ActionStatus>();

function useActions(onChanged: () => void) {
  const environmentId = usePrimaryEnvironmentId();
  const runJob = useAtomCommand(localJobCommand, {
    label: "PR inbox action",
    reportFailure: false,
  });
  const [, setVersion] = useState(0);

  const run = async (pr: InboxPr, action: InboxAction, reason?: string) => {
    if (environmentId === null) return;
    const current = actionStatusByUrl.get(pr.url);
    if (current?.phase === "running") return;
    let script: string;
    try {
      script = actionScript(action, pr, reason);
    } catch (cause) {
      actionStatusByUrl.set(pr.url, {
        phase: "failed",
        action,
        output: cause instanceof Error ? cause.message : String(cause),
      });
      setVersion((value) => value + 1);
      return;
    }
    actionStatusByUrl.set(pr.url, { phase: "running", action });
    setVersion((value) => value + 1);
    const result = await runJob({ environmentId, script });
    if (result._tag === "Success" && result.value.exitCode === 0) {
      actionStatusByUrl.set(pr.url, {
        phase: "done",
        action,
        output: (result.value.stdout || result.value.stderr).trim(),
      });
      // GitHub takes a moment to show the new state everywhere.
      window.setTimeout(onChanged, 4000);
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
    setVersion((value) => value + 1);
  };

  return { run, statusOf: (pr: InboxPr) => actionStatusByUrl.get(pr.url) ?? null };
}

function StatusLine({ status }: { status: ActionStatus }) {
  if (status.phase === "running") {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderIcon className="size-4 animate-spin" /> {ACTION_LABEL[status.action]}: corriendo…
      </div>
    );
  }
  return (
    <div
      className={cn(
        "flex flex-col gap-1 rounded-md border p-2 text-sm",
        status.phase === "done"
          ? "border-success/40 text-success"
          : "border-destructive/40 text-destructive",
      )}
    >
      <div className="flex items-center gap-1.5 font-medium">
        {status.phase === "done" ? <CheckIcon className="size-4" /> : null}
        {ACTION_LABEL[status.action]}: {status.phase === "done" ? "hecho" : "falló"}
      </div>
      {status.output ? (
        <pre className="max-h-32 overflow-auto font-mono text-2xs whitespace-pre-wrap text-muted-foreground">
          {status.output}
        </pre>
      ) : null}
    </div>
  );
}

function PrDetail({
  pr,
  now,
  status,
  onAction,
}: {
  pr: InboxPr;
  now: number;
  status: ActionStatus | null;
  onAction: (action: InboxAction, reason?: string) => void;
}) {
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState("");
  const [hovered, setHovered] = useState<InboxAction | null>(null);
  const busy = status?.phase === "running";
  const actions = GROUP_ACTIONS[pr.group];
  const primary = actions[0]!;

  return (
    <article className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground">
      <ExternalLink href={pr.url} className="font-mono text-xs text-info">
        {pr.repo}#{pr.number} ↗
      </ExternalLink>
      <h3 className="text-lg font-semibold">{pr.headline}</h3>
      {pr.line ? <p className="text-muted-foreground">{pr.line}</p> : null}
      {pr.headline !== pr.title ? (
        <p className="text-xs text-muted-foreground">PR: {pr.title}</p>
      ) : null}

      <div className="flex flex-col gap-1 rounded-md bg-muted/40 p-2 text-sm">
        <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Por qué espera por ti
        </span>
        {pr.reasons.map((reasonText) => (
          <span key={reasonText} className="text-warning">
            {reasonText}
          </span>
        ))}
        {pr.red.slice(0, 3).map((check) =>
          check.url ? (
            <ExternalLink key={check.name} href={check.url} className="text-destructive">
              Ver el log de {check.name} ↗
            </ExternalLink>
          ) : null,
        )}
        <span className="text-xs text-muted-foreground">
          <CiBadge pr={pr} /> · abierto {ageLabel(pr.createdAt, now)} ·{" "}
          {pr.factory ? "repo de la fábrica" : "fuera de la fábrica"}
          {pr.labels.length > 0 ? ` · ${pr.labels.join(", ")}` : ""}
        </span>
      </div>

      {closing ? (
        <div className="flex flex-col gap-2">
          <label className="text-sm font-medium" htmlFor="pr-inbox-close-reason">
            ¿Por qué lo cierras?
          </label>
          <textarea
            id="pr-inbox-close-reason"
            className="min-h-16 rounded-md border bg-background p-2 text-sm"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Ej.: ya no hace falta, lo cubre el PR #123"
            autoFocus
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={busy || reason.trim() === ""}
              onClick={() => {
                onAction("cerrar", reason);
                setClosing(false);
              }}
            >
              Cerrar el PR
            </Button>
            <Button size="sm" variant="outline" onClick={() => setClosing(false)}>
              Cancelar
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-2">
            {actions.map((action) => (
              <Button
                key={action}
                size="sm"
                variant={action === primary ? "default" : "outline"}
                disabled={busy}
                onMouseEnter={() => setHovered(action)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(action)}
                onBlur={() => setHovered(null)}
                onClick={() => (action === "cerrar" ? setClosing(true) : onAction(action))}
              >
                {ACTION_LABEL[action]}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{ACTION_HINT[hovered ?? primary]}</p>
        </div>
      )}

      {status ? <StatusLine status={status} /> : null}
    </article>
  );
}

function InboxView({
  items,
  now,
  onChanged,
}: {
  items: readonly InboxPr[];
  now: number;
  onChanged: () => void;
}) {
  const { run, statusOf } = useActions(onChanged);
  const [group, setGroup] = useState<InboxGroup | null>(null);
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const activeGroup =
    group ??
    GROUP_ORDER.find((candidate) => items.some((item) => item.group === candidate)) ??
    "aprobar";
  const groupItems = items.filter((item) => item.group === activeGroup);
  const selected = groupItems.find((item) => item.url === selectedUrl) ?? groupItems[0] ?? null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-1.5">
        {GROUP_ORDER.map((candidate) => {
          const count = items.filter((item) => item.group === candidate).length;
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
      </div>
      <div className="grid min-h-[28rem] grid-cols-1 gap-3 @3xl/pr-inbox:grid-cols-[minmax(0,22rem)_1fr]">
        <div className="flex max-h-[75vh] flex-col overflow-y-auto rounded-lg border">
          {groupItems.map((pr) => {
            const status = statusOf(pr);
            return (
              <button
                key={pr.url}
                type="button"
                onClick={() => setSelectedUrl(pr.url)}
                className={cn(
                  "flex flex-col gap-0.5 border-b px-3 py-2 text-left last:border-b-0 hover:bg-accent",
                  selected?.url === pr.url && "bg-accent text-accent-foreground",
                )}
              >
                <span className="flex items-center gap-1.5 font-mono text-2xs text-muted-foreground">
                  {pr.repo}#{pr.number} · {ageLabel(pr.createdAt, now)}
                  {status?.phase === "running" ? (
                    <LoaderIcon className="size-3 animate-spin" />
                  ) : null}
                  {status?.phase === "done" ? <CheckIcon className="size-3 text-success" /> : null}
                </span>
                <span className="truncate text-sm font-medium">{pr.headline}</span>
              </button>
            );
          })}
          {groupItems.length === 0 ? (
            <div className="p-3 text-sm text-muted-foreground">Nada en este grupo.</div>
          ) : null}
        </div>
        {selected ? (
          <PrDetail
            key={selected.url}
            pr={selected}
            now={now}
            status={statusOf(selected)}
            onAction={(action, reason) => void run(selected, action, reason)}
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

export function PrInboxPage() {
  const { state, refreshing, error, refresh, clock } = useInboxData();
  const now = state?.loadedAt ?? clock;
  const items = state?.items ?? [];

  return (
    <SidebarInset
      {...workspaceAreaProps("issues", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="@container/pr-inbox flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative bg-background">
          <WorkspaceBreadcrumb ariaLabel="Bandeja PR">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">Bandeja PR · espera por ti</h1>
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
                  Primera lectura: unos 12 segundos. Las siguientes aperturas son instantáneas.
                </div>
                {[0, 1, 2].map((row) => (
                  <div key={row} className="h-24 animate-pulse rounded-lg border bg-muted/40" />
                ))}
              </div>
            ) : (
              <InboxView items={items} now={now} onChanged={() => void refresh()} />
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
