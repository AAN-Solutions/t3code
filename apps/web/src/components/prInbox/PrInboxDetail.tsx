/* oxlint-disable t3code/no-untranslated-copy -- es-DO copy for one owner (AAN); this fork never ships upstream, so it skips the translation catalog. */
import { CheckIcon, LoaderIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";

import { localJobCommand, readCachedFile } from "./localJob";
import {
  ACTION_HINT,
  ACTION_LABEL,
  AGENT_DECIDES_TEXT,
  answerOptions,
  GROUP_ACTIONS,
  HANDLER_LABEL,
  type InboxAction,
  type InboxPr,
  ageLabel,
  failureHint,
  imageCacheName,
  imageMime,
  imagesScript,
} from "./prInboxData";

/** What happened to a PR after the owner's click. */
export type ActionStatus =
  | { readonly phase: "running"; readonly action: InboxAction }
  | { readonly phase: "done"; readonly action: InboxAction; readonly output: string }
  | { readonly phase: "failed"; readonly action: InboxAction; readonly output: string };

export function ExternalLink({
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

export function CiBadge({ pr }: { pr: InboxPr }) {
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

export function HandlerBadge({ pr, compact = false }: { pr: InboxPr; compact?: boolean }) {
  const tone =
    pr.handler === "trabajando"
      ? "bg-success/15 text-success"
      : pr.handler === "en-cola-fabrica"
        ? "bg-info/15 text-info"
        : "bg-destructive/15 text-destructive";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-2xs font-medium",
        tone,
      )}
    >
      {pr.handler === "trabajando" ? <LoaderIcon className="size-3 animate-spin" /> : null}
      {compact
        ? pr.handler === "nadie"
          ? "sin dueño"
          : pr.handler === "trabajando"
            ? "trabajando"
            : "en cola"
        : HANDLER_LABEL[pr.handler]}
    </span>
  );
}

/** Data URLs of screenshots already loaded this session, by image URL. */
const imageDataByUrl = new Map<string, string | null>();

function Screenshots({ urls }: { urls: readonly string[] }) {
  const environmentId = usePrimaryEnvironmentId();
  const runJob = useAtomCommand(localJobCommand, {
    label: "PR inbox images",
    reportFailure: false,
  });
  const readCache = useAtomCommand(readCachedFile, {
    label: "PR inbox image",
    reportFailure: false,
  });
  const [loaded, setLoaded] = useState(() => urls.map((url) => imageDataByUrl.get(url)));
  const [open, setOpen] = useState<string | null>(null);
  const key = urls.join("|");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the PR's screenshots from GitHub through gh on this PC while the PR is shown; the results live outside React (disk cache).
  useEffect(() => {
    if (environmentId === null || urls.length === 0) return;
    let cancelled = false;
    void (async () => {
      const missing = urls.filter((url) => !imageDataByUrl.has(url));
      if (missing.length > 0) {
        await runJob({ environmentId, script: imagesScript(missing) });
        for (const url of missing) {
          // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the effect is keyed on the URL list; the command is new on every render.
          const file = await readCache({ environmentId, name: imageCacheName(url) });
          const base64 = file._tag === "Success" ? file.value : null;
          imageDataByUrl.set(url, base64 ? `data:${imageMime(url)};base64,${base64}` : null);
        }
      }
      if (!cancelled) setLoaded(urls.map((url) => imageDataByUrl.get(url)));
    })();
    return () => {
      cancelled = true;
    };
  }, [environmentId, key]);

  if (urls.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Capturas
      </span>
      <div className="grid grid-cols-2 gap-2 @3xl/pr-inbox:grid-cols-3">
        {urls.map((url, index) => {
          const data = loaded[index];
          const name = decodeURIComponent(url.split("/").at(-1) ?? "captura");
          return (
            <button
              key={url}
              type="button"
              className="flex flex-col gap-1 overflow-hidden rounded-md border bg-muted/30 text-left"
              onClick={() => data && setOpen(data)}
              disabled={!data}
            >
              {data ? (
                <img src={data} alt={name} className="h-28 w-full object-cover object-top" />
              ) : data === null ? (
                <ExternalLink
                  href={url}
                  className="flex h-28 items-center justify-center p-2 text-xs text-muted-foreground"
                >
                  No se pudo cargar · ver en GitHub ↗
                </ExternalLink>
              ) : (
                <div className="h-28 w-full animate-pulse bg-muted/60" />
              )}
              <span className="truncate px-1.5 pb-1 text-2xs text-muted-foreground">{name}</span>
            </button>
          );
        })}
      </div>
      {open ? (
        <button
          type="button"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6"
          onClick={() => setOpen(null)}
          aria-label="Cerrar captura"
        >
          <img src={open} alt="" className="max-h-full max-w-full rounded-md shadow-2xl" />
          <XIcon className="absolute top-4 right-4 size-6 text-white" />
        </button>
      ) : null}
    </div>
  );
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

/** The factory's question, its options as one-click answers, "let the agent decide", and a free answer. */
function AnswerBox({
  pr,
  busy,
  onAction,
}: {
  pr: InboxPr;
  busy: boolean;
  onAction: (action: InboxAction, text?: string) => void;
}) {
  const [text, setText] = useState("");
  const question = pr.stop?.body.replace(/<!--[\s\S]*?-->/g, "").trim() ?? "";
  const options = answerOptions(pr.stop?.body ?? "");
  const noun = pr.kind === "issue" ? "el issue" : "el PR";
  return (
    <div className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/5 p-3">
      <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        La fábrica pregunta{pr.stop ? ` · ${new Date(pr.stop.at).toLocaleString("es-DO")}` : ""}
      </span>
      {question ? (
        <div className="max-h-72 overflow-y-auto text-sm whitespace-pre-wrap">{question}</div>
      ) : (
        <p className="text-sm text-muted-foreground">
          No dejó una pregunta escrita. Abre {noun} para ver el contexto, o deja que el agente
          decida.
        </p>
      )}

      {options.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-2xs text-muted-foreground">
            Elige una opción (responde y reanuda):
          </span>
          <div className="flex flex-wrap gap-1.5">
            {options.map((option) => (
              <Button
                key={option.key}
                size="xs"
                // The agent's own pick stands out: "(recomendado)" in its text.
                variant={/recomend/i.test(option.label) ? "default" : "outline"}
                disabled={busy}
                title={option.label}
                onClick={() => onAction("reanudar", `Opción ${option.key}: ${option.label}`)}
              >
                {/recomend/i.test(option.label) ? "★ " : ""}
                {option.key} ·{" "}
                {option.label.length > 48 ? `${option.label.slice(0, 48)}…` : option.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <textarea
        className="min-h-16 rounded-md border bg-background p-2 text-sm"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="Tu respuesta…"
        aria-label="Tu respuesta"
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={busy || text.trim() === ""}
          onClick={() => onAction("reanudar", text)}
        >
          {ACTION_LABEL.reanudar}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || text.trim() === ""}
          onClick={() => onAction("responder", text)}
        >
          Solo responder
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => onAction("decide-agente")}
        >
          {ACTION_LABEL["decide-agente"]}
        </Button>
      </div>
      <p className="text-2xs text-muted-foreground">
        «Responder y reanudar» y las opciones ponen agent:implement para que la fábrica siga. «Que
        decida el agente» responde: «{AGENT_DECIDES_TEXT}»
      </p>
    </div>
  );
}

export function PrDetail({
  pr,
  now,
  status,
  avatar,
  onAction,
}: {
  pr: InboxPr;
  now: number;
  status: ActionStatus | null;
  avatar: React.ReactNode;
  onAction: (action: InboxAction, reason?: string) => void;
}) {
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState("");
  const [hovered, setHovered] = useState<InboxAction | null>(null);
  const busy = status?.phase === "running";
  // Responder answers in its own box; only Cerrar stays in the button row.
  const answering = pr.group === "responder";
  const actions: readonly InboxAction[] = answering ? ["cerrar"] : GROUP_ACTIONS[pr.group];
  const primary = answering ? null : actions[0]!;
  const showHandler =
    pr.group === "rojo" ||
    pr.group === "limite" ||
    pr.group === "conflicto" ||
    pr.group === "bloqueado";
  const noun = pr.kind === "issue" ? "Issue" : "PR";

  return (
    <article className="flex flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground">
      <div className="flex items-center gap-2">
        {avatar}
        <ExternalLink href={pr.url} className="font-mono text-xs text-info">
          {pr.repo}#{pr.number} ↗
        </ExternalLink>
        {showHandler ? <HandlerBadge pr={pr} /> : null}
      </div>
      <h3 className="text-lg font-semibold">{pr.headline}</h3>
      {pr.line ? <p className="text-muted-foreground">{pr.line}</p> : null}
      {pr.headline !== pr.title ? (
        <p className="text-xs text-muted-foreground">
          {noun}: {pr.title}
        </p>
      ) : null}

      <div className="flex flex-col gap-1 rounded-md bg-muted/40 p-2 text-sm">
        <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {answering ? "Por qué necesita a una persona" : "Por qué espera por ti"}
        </span>
        {pr.reasons.map((reasonText) => (
          <span key={reasonText} className="text-warning">
            {reasonText}
          </span>
        ))}
        {pr.failure && (pr.group === "rojo" || pr.group === "limite") ? (
          <span className="text-xs text-foreground">Cómo: {failureHint(pr.failure)}</span>
        ) : null}
        {pr.group === "bloqueado" && pr.stop ? (
          <span className="text-xs whitespace-pre-wrap text-foreground">
            {pr.stop.body
              .replace(/<!--[\s\S]*?-->/g, "")
              .trim()
              .slice(0, 600)}
          </span>
        ) : null}
        {pr.red.slice(0, 3).map((check) =>
          check.url ? (
            <ExternalLink key={check.name} href={check.url} className="text-destructive">
              Ver el log de {check.name} ↗
            </ExternalLink>
          ) : null,
        )}
        <span className="text-xs text-muted-foreground">
          {pr.kind === "issue" ? "Issue" : <CiBadge pr={pr} />} · abierto{" "}
          {ageLabel(pr.createdAt, now)} ·{" "}
          {pr.factory ? "repo de la fábrica" : "fuera de la fábrica"}
          {pr.labels.length > 0 ? ` · ${pr.labels.join(", ")}` : ""}
        </span>
      </div>

      {answering ? <AnswerBox pr={pr} busy={busy} onAction={onAction} /> : null}

      <Screenshots key={pr.url} urls={pr.images ?? []} />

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
          {(hovered ?? primary) ? (
            <p className="text-xs text-muted-foreground">{ACTION_HINT[(hovered ?? primary)!]}</p>
          ) : null}
        </div>
      )}

      {status ? <StatusLine status={status} /> : null}
    </article>
  );
}
