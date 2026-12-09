/* oxlint-disable t3code/no-untranslated-copy -- es-DO copy for one owner (AAN); this fork never ships upstream, so it skips the translation catalog. */
/** Single-quoted PowerShell literal. */
export function psQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** The owners whose open PRs the inbox reads. */
export const INBOX_OWNERS = ["AAN-Solutions", "AngelDuran23"] as const;
export const OWNER_LOGIN = "AngelDuran23";

export type InboxGroup =
  | "responder"
  | "aprobar"
  | "fusionar"
  | "rojo"
  | "limite"
  | "conflicto"
  | "bloqueado";

export const GROUP_ORDER: readonly InboxGroup[] = [
  "responder",
  "aprobar",
  "fusionar",
  "rojo",
  "limite",
  "conflicto",
  "bloqueado",
];

export const GROUP_LABEL: Record<InboxGroup, string> = {
  responder: "Responder",
  aprobar: "Aprobar",
  fusionar: "Fusionar",
  rojo: "CI en rojo",
  limite: "Límite de intentos",
  conflicto: "Conflicto",
  bloqueado: "Bloqueado",
};

/** The newest factory comment that says why an item stopped (not a claim mark). */
export interface StopComment {
  readonly body: string;
  readonly at: string;
}

export interface RawPr {
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly isDraft: boolean;
  readonly mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  readonly reviewDecision: string | null;
  readonly ownerApproved: boolean;
  readonly labels: readonly string[];
  readonly ci: "SUCCESS" | "FAILURE" | "ERROR" | "PENDING" | "EXPECTED" | null;
  readonly red: readonly { readonly name: string; readonly url: string | null }[];
  readonly novedad: string | null;
  /** Screenshots the PR body embeds from its repo (`/blob/<sha>/<path>`), at most 8. */
  readonly images?: readonly string[];
  /** "issue" for an open issue the factory stopped on; PRs omit it. */
  readonly kind?: "issue";
  /** Under agent:blocked or needs-a-human: the factory's newest stop comment. */
  readonly stop?: StopComment | null;
  /** The owner's newest comment time, or null. */
  readonly ownerReplyAt?: string | null;
}

/** Who works on a PR now, from the factory's labels (aan-factory gate.mjs: CLAIM, TRIGGERS). */
export type Handler = "trabajando" | "en-cola-fabrica" | "nadie";

export const HANDLER_LABEL: Record<Handler, string> = {
  trabajando: "La fábrica lo trabaja ahora",
  "en-cola-fabrica": "En cola de la fábrica",
  nadie: "Nadie lo trabaja",
};

export function handlerOf(labels: readonly string[]): Handler {
  if (labels.includes("agent:in-progress")) return "trabajando";
  if (labels.includes("agent:implement") || labels.includes("agent:review"))
    return "en-cola-fabrica";
  return "nadie";
}

export interface FactoryConfig {
  readonly owner?: string;
  readonly risky?: Record<string, readonly string[]>;
  readonly review?: Record<string, string>;
}

export interface InboxPr extends RawPr {
  readonly group: InboxGroup;
  readonly factory: boolean;
  readonly headline: string;
  readonly line: string | null;
  readonly reasons: readonly string[];
  readonly riskCategories: readonly string[];
  readonly handler: Handler;
  /** CI en rojo and Límite sub-group: the first failing check, or "sin check". */
  readonly failure: string | null;
}

/**
 * GitHub's search takes 20-40 s for ~450 PRs. Reading each repository's open PRs is faster:
 * one call lists the repos that have open PRs (~3 s), then one paginated call per repo runs
 * in parallel (~7 s for all of them).
 */
const REPO_LIST_QUERY = `query {
  a: organization(login: "AAN-Solutions") { repositories(first: 100, isArchived: false) {
    nodes { nameWithOwner pullRequests(states: OPEN) { totalCount } } } }
  b: user(login: "AngelDuran23") { repositories(first: 100, isArchived: false, ownerAffiliations: OWNER) {
    nodes { nameWithOwner pullRequests(states: OPEN) { totalCount } } } }
}`;

const REPO_LIST_JQ = `.data.a.repositories.nodes[], .data.b.repositories.nodes[] | select(.pullRequests.totalCount > 0) | .nameWithOwner`;

const REPO_PRS_QUERY = `query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    object(expression: "HEAD:.github/factory.json") { ... on Blob { text } }
    pullRequests(states: OPEN, first: 100, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url body createdAt updatedAt isDraft mergeable reviewDecision
        labels(first: 30) { nodes { name } }
        latestOpinionatedReviews(first: 20) { nodes { state author { login } } }
        comments(last: 6) { nodes { author { login } body createdAt } }
        commits(last: 1) { nodes { commit { statusCheckRollup { state
          contexts(first: 40) { nodes { __typename
            ... on CheckRun { name conclusion detailsUrl }
            ... on StatusContext { context state targetUrl } } } } } } }
      }
    }
    issues(states: OPEN, first: 50, filterBy: { labels: ["agent:blocked", "needs-a-human"] }) {
      nodes {
        number title url createdAt updatedAt
        labels(first: 30) { nodes { name } }
        comments(last: 6) { nodes { author { login } body createdAt } }
      }
    }
  }
}`;

/** jq: the newest factory comment that is not a claim mark, as {body, at}; null when none. aan-factory bandeja/classify.mjs. */
const STOP_JQ = `([.comments.nodes[]
  | select((.author.login // "") | ascii_downcase | . == "aan-factory" or . == "aan-factory[bot]" or . == "app/aan-factory")
  | select(.body | test("^\\\\s*<!-- factory:claim run=") | not)] | last
  | if . then {body: .body[0:3000], at: .createdAt} else null end)`;

const STOPPED_JQ = `([.labels.nodes[].name] | any(. == "agent:blocked" or . == "needs-a-human"))`;

/** jq: when the owner last commented, or null. A reply after the stop comment is an answer. */
const OWNER_REPLY_JQ = `([.comments.nodes[] | select(.author.login == "${OWNER_LOGIN}") | .createdAt] | last)`;

const REPO_PRS_JQ = `.data.repository as $repo
| (if $repo.object.text then {kind: "factory", repo: $repo.nameWithOwner, config: $repo.object.text} else empty end),
  ($repo.pullRequests.nodes[] | select(.isDraft | not) | {
  repo: $repo.nameWithOwner, number, title, url, createdAt, updatedAt, isDraft, mergeable, reviewDecision,
  ownerApproved: ([.latestOpinionatedReviews.nodes[] | select(.author.login == "${OWNER_LOGIN}" and .state == "APPROVED")] | length > 0),
  labels: [.labels.nodes[].name],
  ci: (.commits.nodes[0].commit.statusCheckRollup.state // null),
  red: [(.commits.nodes[0].commit.statusCheckRollup.contexts.nodes // [])[]
    | select((.conclusion // .state) as $s | ["FAILURE","ERROR","TIMED_OUT","STARTUP_FAILURE"] | index($s))
    | {name: (.name // .context), url: (.detailsUrl // .targetUrl)}],
  novedad: (((.body // "") | [capture("(?s)##\\\\s*Novedad[^\\\\n]*\\\\n(?<n>.*?)(\\\\n##\\\\s|$)")] | first | .n) // null),
  images: ([(.body // "") | match("https://github\\\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/blob/[0-9a-f]{7,40}/[A-Za-z0-9._/%-]+\\\\.(png|jpe?g|gif|webp)"; "gi") | .string] | unique | .[0:8]),
  stop: (if ${STOPPED_JQ} then ${STOP_JQ} else null end),
  ownerReplyAt: ${OWNER_REPLY_JQ}
}),
  ($repo.issues.nodes[] | {
  kind: "issue", repo: $repo.nameWithOwner, number, title, url, createdAt, updatedAt,
  labels: [.labels.nodes[].name], stop: ${STOP_JQ}, ownerReplyAt: ${OWNER_REPLY_JQ}
})`;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Windows PowerShell 5.1 drops bare double quotes from native arguments. */
function nativeArg(value: string): string {
  return psQuote(value.replaceAll('"', '\\"'));
}

const PARALLEL_CALLS = 12;
/** A normal read takes about 20 s in all; one repo's gh call past this is stuck. */
const REPO_READ_TIMEOUT_S = 60;

/** Prints one stamp line, one line per factory config, then one line per open non-draft PR. */
export function searchScript(): string {
  return [
    "$dir = Join-Path $HOME '.t3\\pr-inbox'",
    "$utf8 = New-Object Text.UTF8Encoding $false",
    "$qf = Join-Path $dir 'repo-prs.graphql'",
    `[IO.File]::WriteAllText($qf, ${psQuote(oneLine(REPO_PRS_QUERY))}, $utf8)`,
    `$jq = ${psQuote(oneLine(REPO_PRS_JQ))}`,
    // Start-Process hands one command line to Windows: quote it by CommandLineToArgv's rules.
    "function Format-Arg([string]$s) { '\"' + (($s -replace '(\\\\*)\"', '$1$1\\\"') -replace '(\\\\+)$', '$1$1') + '\"' }",
    `$repos = @(gh api graphql -f query=${nativeArg(oneLine(REPO_LIST_QUERY))} --jq ${nativeArg(REPO_LIST_JQ)})`,
    "if ($LASTEXITCODE -ne 0) { throw ('gh no pudo listar los repos (código ' + $LASTEXITCODE + ')') }",
    // Each run gets its own folder: two runs at once (a click and the auto-refresh) never share files.
    "$parts = Join-Path $dir ('parts-' + [guid]::NewGuid().ToString('N'))",
    "New-Item -ItemType Directory -Force $parts | Out-Null",
    "$procs = @(); $i = 0",
    "foreach ($repo in $repos) {",
    "  $owner, $name = $repo.Trim().Split('/')",
    "  $part = Join-Path $parts ('part-' + $i + '.ndjson'); $i++",
    "  $argLine = 'api graphql --paginate -F owner=' + $owner + ' -F name=' + $name + ' -F query=@' + (Format-Arg $qf) + ' --jq ' + (Format-Arg $jq)",
    "  $procs += Start-Process -FilePath gh -ArgumentList $argLine -NoNewWindow -PassThru -RedirectStandardOutput $part -RedirectStandardError ($part + '.err')",
    `  while (@($procs | Where-Object { -not $_.HasExited }).Count -ge ${PARALLEL_CALLS}) { Start-Sleep -Milliseconds 50 }`,
    "}",
    // A stalled gh call (seen once: 19 s of parts, then no output) must not hold the whole read.
    `$procs | Wait-Process -Timeout ${REPO_READ_TIMEOUT_S} -ErrorAction SilentlyContinue`,
    "$stuck = @($procs | Where-Object { -not $_.HasExited })",
    `if ($stuck.Count -gt 0) { $stuck | Stop-Process -Force -ErrorAction SilentlyContinue; [Console]::Error.WriteLine('gh tardó más de ${REPO_READ_TIMEOUT_S} s en ' + $stuck.Count + ' repo(s): esos se leen en la próxima vuelta') }`,
    '\'{"kind":"stamp","at":"\' + (Get-Date).ToUniversalTime().ToString(\'o\') + \'","repos":\' + $repos.Count + \'}\'',
    "Get-ChildItem (Join-Path $parts 'part-*.ndjson') | ForEach-Object { [IO.File]::ReadAllText($_.FullName, $utf8) }",
    "Remove-Item $parts -Recurse -Force -ErrorAction SilentlyContinue",
  ].join("\n");
}

/** The changed files of the PRs that wait on the owner's review, in one call. */
export function detailsScript(reviewPrs: readonly RawPr[]): string {
  if (reviewPrs.length === 0) return '\'{"kind":"none"}\'';
  const fields = reviewPrs
    .map((pr, index) => {
      const [owner, name] = pr.repo.split("/");
      return `p${index}: repository(owner: "${owner}", name: "${name}") { nameWithOwner pullRequest(number: ${pr.number}) { number files(first: 100) { nodes { path } } } }`;
    })
    .join(" ");
  const jq = `.data[] | {kind: "files", repo: .nameWithOwner, number: .pullRequest.number, files: [.pullRequest.files.nodes[].path]}`;
  return `gh api graphql -f query=${nativeArg(`query { ${fields} }`)} --jq ${nativeArg(jq)}`;
}

export type InboxAction =
  | "responder"
  | "reanudar"
  | "decide-agente"
  | "aprobar"
  | "fusionar"
  | "reintentar"
  | "devolver"
  | "cerrar";

export const ACTION_LABEL: Record<InboxAction, string> = {
  responder: "Responder",
  reanudar: "Responder y reanudar",
  "decide-agente": "Que decida el agente",
  aprobar: "Aprobar",
  fusionar: "Fusionar",
  reintentar: "Reintentar",
  devolver: "Devolver a la fábrica",
  cerrar: "Cerrar",
};

/** The owner's answer when the agent should go with its own recommendation. */
export const AGENT_DECIDES_TEXT =
  "Decide tú: sigue con tu recomendación y explica en el PR qué elegiste y por qué.";

/** What each action does, in the owner's words: shown under the button before the click. */
export const ACTION_HINT: Record<InboxAction, string> = {
  responder:
    "Publica tu respuesta como comentario de AngelDuran23. La fábrica la lee en su próxima corrida.",
  reanudar: "Publica tu respuesta y pone agent:implement: la fábrica sigue ahora con tu respuesta.",
  "decide-agente":
    "Responde «decide tú, sigue con tu recomendación» y pone agent:implement: el agente elige y explica por qué.",
  aprobar:
    "Approve de GitHub como AngelDuran23. En un repo de la fábrica, la fábrica fusiona cuando el CI esté verde.",
  fusionar: "Pone el PR en la cola de pr-merge-green en aan-vps. Solo fusiona con el CI en verde.",
  reintentar:
    "Quita y vuelve a poner agent:review como el dueño: la fábrica vuelve a contar sus intentos.",
  devolver: "Pone agent:implement: la fábrica vuelve a trabajar el PR.",
  cerrar: "Cierra el PR con la razón que escribas.",
};

export const GROUP_ACTIONS: Record<InboxGroup, readonly InboxAction[]> = {
  responder: ["responder", "reanudar", "decide-agente", "cerrar"],
  aprobar: ["aprobar", "cerrar"],
  fusionar: ["fusionar", "cerrar"],
  rojo: ["devolver", "cerrar"],
  limite: ["reintentar", "cerrar"],
  conflicto: ["devolver", "cerrar"],
  bloqueado: ["devolver", "cerrar"],
};

/** The command an owner's click runs on this PC. Only a click calls it. */
export function actionScript(
  action: InboxAction,
  pr: { repo: string; number: number; kind?: "issue" | undefined },
  reason?: string,
): string {
  const target = `${pr.number} -R ${psQuote(pr.repo)}`;
  const cli = pr.kind === "issue" ? "gh issue" : "gh pr";
  const comment = (text: string) => {
    const body = text.trim();
    if (!body) throw new Error("Escribe tu respuesta.");
    return `${cli} comment ${target} --body ${nativeArg(body)}`;
  };
  switch (action) {
    case "responder":
      return comment(reason ?? "");
    case "reanudar":
      return [comment(reason ?? ""), `${cli} edit ${target} --add-label agent:implement`].join(
        "; ",
      );
    case "decide-agente":
      return [
        comment(AGENT_DECIDES_TEXT),
        `${cli} edit ${target} --add-label agent:implement`,
      ].join("; ");
    case "aprobar":
      return `gh pr review ${target} --approve`;
    case "fusionar":
      return `ssh -o BatchMode=yes -o ConnectTimeout=15 vps-agent ${nativeArg(`bash -lc "~/bin/pr-merge-green --enqueue ${pr.number} ${pr.repo}"`)}`;
    case "reintentar":
      return [
        `gh pr edit ${target} --remove-label agent:review`,
        `gh pr edit ${target} --add-label agent:review`,
      ].join("; ");
    case "devolver":
      return `${cli} edit ${target} --add-label agent:implement`;
    case "cerrar": {
      const text = (reason ?? "").trim();
      if (!text) throw new Error("Escribe la razón del cierre.");
      return `${cli} close ${target} --comment ${nativeArg(text.replace(/\r?\n/g, " "))}`;
    }
  }
}

export function parseNdjson<T>(text: string): T[] {
  const rows: T[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      rows.push(JSON.parse(trimmed) as T);
    } catch {
      // A partial line from an interrupted run: skip it.
    }
  }
  return rows;
}

function globToRegExp(glob: string): RegExp {
  let pattern = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]!;
    if (char === "*" && glob[index + 1] === "*") {
      pattern += ".*";
      index += 1;
      if (glob[index + 1] === "/") index += 1;
    } else if (char === "*") {
      pattern += "[^/]*";
    } else if (char === "?") {
      pattern += "[^/]";
    } else {
      pattern += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${pattern}$`);
}

export function riskCategoriesFor(config: FactoryConfig | null, files: readonly string[]) {
  const categories = new Set<string>();
  for (const file of files) {
    if (file.startsWith(".github/")) categories.add(".github");
    if (/(^|\/)migrations\//.test(file)) categories.add("migraciones");
  }
  for (const [category, globs] of Object.entries(config?.risky ?? {})) {
    if (globs.some((glob) => files.some((file) => globToRegExp(glob).test(file)))) {
      categories.add(category);
    }
  }
  return [...categories];
}

/** The plain explanation: the Novedad's Título and Línea, or the PR title when it has none. */
function explanation(pr: RawPr): { headline: string; line: string | null } {
  const text = pr.novedad?.trim() ?? "";
  const title = /T[ií]tulo:\**\s*(.+)/.exec(text)?.[1]?.trim();
  const line = /L[ií]nea:\**\s*(.+)/.exec(text)?.[1]?.trim();
  if (title) return { headline: title, line: line ?? null };
  return { headline: pr.title, line: null };
}

const BLOCKED_LABELS = ["agent:blocked", "needs-a-human"];

// A port of aan-factory bandeja/classify.mjs (FAILURES, asksOwner, asksMigrationOk), so the inbox and
// the factory agree on why an item stopped.
const prose = (body: string) => body.replace(/<!--[\s\S]*?-->/g, "");
const STATION = /^Estación de fusiones:/;
const FAILURES: ReadonlyArray<readonly [string, (body: string) => boolean]> = [
  ["tope-de-corridas", (b) => /had \d+ (?:rework )?runs[^.]*, the cap is \d+/.test(b)],
  ["corrida-detenida", (b) => /\*\*The factory stopped this run:\*\*/.test(b)],
  ["reclamo-soltado", (b) => /\*\*The factory released the claim on #\d+:\*\*/.test(b)],
  [
    "conflicto",
    (b) =>
      /^<!-- factory:conflict head=/.test(b) || (STATION.test(b) && /`fuera-conflicto/.test(b)),
  ],
  [
    "ci-roja",
    (b) =>
      /^<!-- factory:ci state=red /.test(b) ||
      (STATION.test(b) && /`fuera-rojo/.test(b)) ||
      /runner failure|falla del runner/i.test(b),
  ],
  [
    "espera-otro",
    (b) =>
      /^(?:\*\*)?\s*(?:Bloqueado por|Blocked by|Espera a|Waits (?:on|for))\s+(?:PR\s+)?#?\d+/i.test(
        prose(b).trim(),
      ),
  ],
  [
    "estacion",
    (b) =>
      (STATION.test(b) && /salió de la cola/.test(b)) ||
      /\*\*The merge station refused #\d+/.test(b) ||
      /\*\*The factory did not send #\d+ to the merge station:\*\*/.test(b),
  ],
  ["bloqueo-de-la-fabrica", (b) => /\*\*The factory blocked #\d+:\*\*/.test(b)],
];

const FAILURE_REASON: Record<string, string> = {
  "tope-de-corridas": "La fábrica llegó a su tope de corridas",
  "corrida-detenida": "La fábrica detuvo la corrida",
  "reclamo-soltado": "La fábrica soltó el reclamo",
  conflicto: "Conflicto con la rama base",
  "ci-roja": "El CI quedó en rojo",
  "espera-otro": "Espera otro PR o issue",
  estacion: "La estación de fusiones lo sacó de la cola",
  "bloqueo-de-la-fabrica": "La fábrica lo bloqueó",
  "sin-causa": "La fábrica se detuvo sin decir por qué",
};

const asksOwner = (body: string) => {
  const text = prose(body)
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]*`/g, "");
  return (
    /[?¿]/.test(text) ||
    /\b(?:Opciones|Options|Recomendad[oa]|recommended|Responde|Reply)\b/i.test(text)
  );
};

const asksMigrationOk = (body: string) =>
  STATION.test(body) && /OK del dueño/.test(body) && !/llegó el OK del dueño/.test(body);

/** Why a stopped item (agent:blocked or needs-a-human) waits: a question, a migration OK, or a failure. */
export function stopKind(
  stop: StopComment | null | undefined,
  labels: readonly string[],
): { kind: "responder" | "migracion" | "falla"; reason: string } {
  const body = stop?.body.trimStart() ?? "";
  if (stop && asksMigrationOk(body))
    return { kind: "migracion", reason: "La estación espera tu OK para la migración" };
  const failure = stop ? FAILURES.find(([, test]) => test(body)) : undefined;
  if (failure) return { kind: "falla", reason: failure[0] };
  if (stop && asksOwner(body))
    return { kind: "responder", reason: "La fábrica te hace una pregunta" };
  return labels.includes("needs-a-human")
    ? { kind: "responder", reason: "La fábrica pide que una persona lo mire" }
    : { kind: "falla", reason: "sin-causa" };
}

/** Answer options an agent lists ("**A)** …", "1. …", "- Opción B: …"): one quick-reply button each. */
export function answerOptions(body: string): ReadonlyArray<{ key: string; label: string }> {
  const options: { key: string; label: string }[] = [];
  for (const raw of prose(body).split(/\r?\n/)) {
    const line = raw.replace(/\*\*/g, "").trim();
    const match =
      /^(?:[-*]\s*)?(?:Opci[oó]n\s+)?([A-H])[).:\]-]\s+(.{3,})$/i.exec(line) ??
      /^(?:[-*]\s*)?Option\s+([A-H])[).:-]?\s+(.{3,})$/i.exec(line) ??
      /^([1-8])[.)]\s+(.{3,})$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toUpperCase();
    if (options.some((option) => option.key === key)) continue;
    options.push({ key, label: match[2]!.slice(0, 140) });
  }
  return options.length >= 2 ? options.slice(0, 6) : [];
}

export function classify(
  pr: RawPr,
  factoryConfig: FactoryConfig | null,
  files: readonly string[] | null,
): InboxPr | null {
  if (pr.isDraft) return null;
  // The merge station holds it (en-cola) or deploys it (desplegando): it no longer waits on the owner.
  if (pr.labels.includes("en-cola") || pr.labels.includes("desplegando")) return null;
  const factory = factoryConfig !== null;
  const { headline, line } = explanation(pr);
  const riskCategories = files ? riskCategoriesFor(factoryConfig, files) : [];
  const reasons: string[] = [];
  let group: InboxGroup | null = null;

  const stopped = BLOCKED_LABELS.some((label) => pr.labels.includes(label));
  // A stopped item with a trigger or a claim waits on the factory, not the owner: the owner's
  // trigger launches the run, and the launch takes the stop labels off (aan-factory gate.mjs).
  if (stopped && handlerOf(pr.labels) !== "nadie") return null;
  const stop = stopped ? stopKind(pr.stop, pr.labels) : null;
  const awaitsApprove = pr.labels.includes("needs-human-review") && !pr.ownerApproved;
  const answered =
    pr.stop != null &&
    pr.ownerReplyAt != null &&
    Date.parse(pr.ownerReplyAt) > Date.parse(pr.stop.at);

  // The factory's order (KINDS): a question or a migration OK first, then the Approve, then a failure.
  if (stop?.kind === "responder") {
    group = "responder";
    // A bot never clears the stop labels: after an answer, only the owner's trigger resumes it.
    if (answered) reasons.push("Ya respondiste; falta Reanudar para que la fábrica siga");
    reasons.push(stop.reason);
  } else if (stop?.kind === "migracion" && pr.kind !== "issue") {
    // pr-merge-station.mjs: the owner's OK is an Approve on the PR's final commit.
    group = "aprobar";
    reasons.push("La estación de fusiones espera tu OK para la migración: tu Approve lo da");
  } else if (awaitsApprove && pr.kind !== "issue") {
    group = "aprobar";
    reasons.push(
      riskCategories.length > 0
        ? `Ruta riesgosa: ${riskCategories.join(", ")}`
        : "Etiqueta needs-human-review",
    );
  } else if (pr.mergeable === "CONFLICTING" || stop?.reason === "conflicto") {
    group = "conflicto";
    reasons.push("Conflicto con la rama base");
  } else if (stop?.reason === "tope-de-corridas") {
    group = "limite";
    reasons.push(FAILURE_REASON["tope-de-corridas"]!);
  } else if (stop && stop.reason !== "ci-roja") {
    group = "bloqueado";
    reasons.push(FAILURE_REASON[stop.reason] ?? stop.reason);
  } else if (pr.ci === "FAILURE" || pr.ci === "ERROR" || stop?.reason === "ci-roja") {
    group = "rojo";
    reasons.push(
      pr.red.length > 0
        ? `Check en rojo: ${pr.red.map((check) => check.name).join(", ")}`
        : "CI en rojo",
    );
  } else if (
    !factory &&
    pr.kind !== "issue" &&
    pr.ci === "SUCCESS" &&
    pr.mergeable === "MERGEABLE"
  ) {
    group = "fusionar";
    reasons.push("CI verde, fuera de la fábrica: espera la fusión");
  }

  if (group === null) return null;
  const failure =
    group === "rojo" || group === "limite"
      ? (pr.red[0]?.name ?? (pr.ci === "FAILURE" ? "sin check" : null))
      : group === "bloqueado"
        ? (reasons[0] ?? null)
        : null;
  return {
    ...pr,
    group,
    factory,
    headline,
    line,
    reasons,
    riskCategories,
    handler: handlerOf(pr.labels),
    failure,
  };
}

/** The cache file of one screenshot: FNV-1a of its URL, so the same image is fetched once. */
export function imageCacheName(url: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < url.length; index += 1) {
    hash ^= url.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `img-${hash.toString(16).padStart(8, "0")}.b64`;
}

export function imageMime(url: string): string {
  const ext = /\.(png|jpe?g|gif|webp)$/i.exec(url)?.[1]?.toLowerCase() ?? "png";
  return ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`;
}

const BLOB_URL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([0-9a-f]{7,40})\/(.+)$/i;

/**
 * Screenshots live in private repos, which the app's browser cannot open. gh fetches each one
 * as base64 (contents API) into its own cache file; files already cached are skipped.
 */
export function imagesScript(urls: readonly string[]): string {
  const lines = [
    "$dir = Join-Path $HOME '.t3\\pr-inbox'",
    "$utf8 = New-Object Text.UTF8Encoding $false",
  ];
  for (const url of urls) {
    const match = BLOB_URL.exec(url);
    if (!match) continue;
    const [, owner, repo, sha, path] = match;
    const file = imageCacheName(url);
    lines.push(
      `$f = Join-Path $dir '${file}'`,
      `if (-not (Test-Path $f)) { $c = gh api ${psQuote(`repos/${owner}/${repo}/contents/${path}?ref=${sha}`)} --jq .content; if ($LASTEXITCODE -eq 0) { [IO.File]::WriteAllText($f, (($c -join '') -replace '\\s', ''), $utf8) } }`,
    );
  }
  lines.push('\'{"kind":"images"}\'');
  return lines.join("\n");
}

/** What a failing check usually means, and the owner's way out. Keyed by common check names. */
export function failureHint(check: string): string {
  const name = check.toLowerCase();
  if (/conflict|rebase/.test(name))
    return "La rama choca con main: la fábrica la rebasa con Devolver.";
  if (/lint|fmt|format|pint|prettier|oxlint/.test(name))
    return "Formato o lint: un arreglo mecánico; Devolver a la fábrica lo resuelve.";
  if (/type|tsc|phpstan|larastan/.test(name))
    return "Tipos: el código no compila; Devolver a la fábrica.";
  if (/gate|deploy-gate|migration/.test(name))
    return "La compuerta lo frenó: revisa el log; si es una regla vieja, Cerrar o Reintentar.";
  if (/test|pest|phpunit|vitest|e2e|playwright/.test(name))
    return "Un test falla: mira el log; la fábrica lo repara con Devolver.";
  if (/build|vite/.test(name)) return "El build falla: Devolver a la fábrica.";
  return "Mira el log del check; Devolver si la fábrica debe arreglarlo.";
}

export function ageLabel(iso: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `hace ${hours} h`;
  return `hace ${Math.round(hours / 24)} d`;
}

/** A job script: runs `body`, then writes its output, errors and exit code to files the page reads. */
export function encodePowerShell(script: string): string {
  const bytes = new Uint8Array(script.length * 2);
  for (let index = 0; index < script.length; index += 1) {
    const code = script.charCodeAt(index);
    bytes[index * 2] = code & 0xff;
    bytes[index * 2 + 1] = code >> 8;
  }
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function wrapScript(jobId: string, body: string, cacheAs: string | undefined): string {
  const dir = "$HOME\\.t3\\pr-inbox";
  const base = `${dir}\\${jobId}`;
  return [
    "$ErrorActionPreference = 'Continue'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    "$utf8 = New-Object Text.UTF8Encoding $false",
    `New-Item -ItemType Directory -Force "${dir}" | Out-Null`,
    // Finished jobs' files and a killed run's parts folder: the page read them long ago.
    `Get-ChildItem "${dir}\\job-*", "${dir}\\parts-*" -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt (Get-Date).AddMinutes(-30) } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue`,
    `$out = "${base}.out"; $err = "${base}.err"; $done = "${base}.done"`,
    "$code = 0",
    "try {",
    `  $stdout = & { ${body} } 2>$err | Out-String`,
    "  $code = $LASTEXITCODE; if ($null -eq $code) { $code = 0 }",
    "} catch { $code = 1; [IO.File]::AppendAllText($err, $_.ToString(), $utf8) }",
    "[IO.File]::WriteAllText($out, [string]$stdout, $utf8)",
    // `2>$file` writes UTF-16 in Windows PowerShell; the page reads UTF-8.
    "if (Test-Path $err) { [IO.File]::WriteAllText($err, [IO.File]::ReadAllText($err).Trim(), $utf8) }",
    cacheAs
      ? `if ($code -eq 0) { [IO.File]::WriteAllText("${dir}\\${cacheAs}", [string]$stdout, $utf8) }`
      : "",
    "[IO.File]::WriteAllText($done, [string]$code, $utf8)",
  ]
    .filter(Boolean)
    .join("\n");
}
