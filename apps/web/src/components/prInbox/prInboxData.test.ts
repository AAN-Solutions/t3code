import { describe, expect, it } from "vite-plus/test";

import {
  type RawPr,
  actionScript,
  answerOptions,
  classify,
  stopKind,
  failureHint,
  handlerOf,
  imageCacheName,
  riskCategoriesFor,
} from "./prInboxData";

const pr = (overrides: Partial<RawPr> = {}): RawPr => ({
  repo: "AAN-Solutions/punto",
  number: 42,
  title: "feat: algo",
  url: "https://github.com/AAN-Solutions/punto/pull/42",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  isDraft: false,
  mergeable: "MERGEABLE",
  reviewDecision: null,
  ownerApproved: false,
  labels: [],
  ci: "SUCCESS",
  red: [],
  novedad: null,
  ...overrides,
});

const factory = { owner: "AngelDuran23", risky: { dinero: ["app/Services/Billing/**"] } };

describe("classify", () => {
  it("puts a conflicting PR in Conflicto before anything else", () => {
    expect(classify(pr({ mergeable: "CONFLICTING", ci: "FAILURE" }), factory, null)?.group).toBe(
      "conflicto",
    );
  });

  it("puts a PR at the factory's run cap in Límite, with its failing check", () => {
    const item = classify(
      pr({
        labels: ["agent:blocked"],
        ci: "FAILURE",
        red: [{ name: "test", url: null }],
        stop: {
          body: "#42 had 3 rework runs on this head, the cap is 3.",
          at: "2026-12-09T00:00:00Z",
        },
      }),
      factory,
      null,
    );
    expect(item?.group).toBe("limite");
    expect(item?.failure).toBe("test");
  });

  it("puts a factory question in Responder, before the Approve", () => {
    const item = classify(
      pr({
        labels: ["needs-a-human", "needs-human-review"],
        stop: { body: "Opciones:\nA) Mantener el campo\nB) Borrarlo\n¿Cuál prefieres?", at: "x" },
      }),
      factory,
      null,
    );
    expect(item?.group).toBe("responder");
    expect(item?.reasons[0]).toContain("pregunta");
  });

  it("drops a stopped item the owner already resumed: it waits on the factory", () => {
    const question = { body: "Opciones:\nA) Mantener\nB) Borrar", at: "2026-12-09T10:00:00Z" };
    expect(
      classify(pr({ labels: ["needs-a-human", "agent:implement"], stop: question }), factory, null),
    ).toBeNull();
    expect(
      classify(pr({ labels: ["agent:blocked", "agent:in-progress"] }), factory, null),
    ).toBeNull();
  });

  it("keeps an answered question that nobody resumed, and says Reanudar is missing", () => {
    const item = classify(
      pr({
        labels: ["needs-a-human"],
        stop: { body: "¿Seguimos con Stripe o con Azul?", at: "2026-12-09T10:00:00Z" },
        ownerReplyAt: "2026-12-09T10:05:00Z",
      }),
      factory,
      null,
    );
    expect(item?.group).toBe("responder");
    expect(item?.reasons[0]).toContain("falta Reanudar");
    const unanswered = classify(
      pr({
        labels: ["needs-a-human"],
        stop: { body: "¿Seguimos con Stripe o con Azul?", at: "2026-12-09T10:00:00Z" },
        ownerReplyAt: "2026-12-09T09:00:00Z",
      }),
      factory,
      null,
    );
    expect(unanswered?.reasons[0]).not.toContain("falta Reanudar");
  });

  it("asks for the migration OK as an Approve", () => {
    const item = classify(
      pr({
        labels: ["agent:blocked"],
        stop: { body: "Estación de fusiones: espera el OK del dueño para la migración.", at: "x" },
      }),
      factory,
      null,
    );
    expect(item?.group).toBe("aprobar");
  });

  it("puts a stop with no question and no named cause in Bloqueado", () => {
    expect(classify(pr({ labels: ["agent:blocked"] }), factory, null)?.group).toBe("bloqueado");
  });

  it("keeps a factory issue that asks the owner", () => {
    const item = classify(
      pr({
        kind: "issue",
        labels: ["needs-a-human"],
        ci: null,
        mergeable: "UNKNOWN",
        stop: { body: "¿Seguimos con Stripe o con Azul?", at: "x" },
      }),
      factory,
      null,
    );
    expect(item?.group).toBe("responder");
  });

  it("marks a red PR nobody works on, and one the factory claimed", () => {
    expect(classify(pr({ ci: "FAILURE" }), factory, null)?.handler).toBe("nadie");
    expect(
      classify(pr({ ci: "FAILURE", labels: ["agent:in-progress"] }), factory, null)?.handler,
    ).toBe("trabajando");
  });

  it("drops PRs the merge station holds or deploys", () => {
    expect(classify(pr({ labels: ["en-cola"] }), factory, null)).toBeNull();
    expect(classify(pr({ labels: ["desplegando"] }), factory, null)).toBeNull();
  });

  it("asks for an Approve only until the owner gave one", () => {
    expect(classify(pr({ labels: ["needs-human-review"] }), factory, null)?.group).toBe("aprobar");
    expect(
      classify(pr({ labels: ["needs-human-review"], ownerApproved: true }), factory, null),
    ).toBeNull();
  });

  it("offers Fusionar only outside the factory", () => {
    expect(classify(pr(), null, null)?.group).toBe("fusionar");
    expect(classify(pr(), factory, null)).toBeNull();
  });

  it("explains with the Novedad's Título and Línea", () => {
    const item = classify(
      pr({
        ci: "FAILURE",
        novedad: "- **Título:** Cobro nuevo\n- **Línea:** Ahora puedes cobrar.",
      }),
      factory,
      null,
    );
    expect(item?.headline).toBe("Cobro nuevo");
    expect(item?.line).toBe("Ahora puedes cobrar.");
  });
});

describe("handlerOf", () => {
  it("reads the factory's claim and trigger labels", () => {
    expect(handlerOf(["agent:in-progress"])).toBe("trabajando");
    expect(handlerOf(["agent:implement"])).toBe("en-cola-fabrica");
    expect(handlerOf(["agent:review"])).toBe("en-cola-fabrica");
    expect(handlerOf(["fix"])).toBe("nadie");
  });
});

describe("riskCategoriesFor", () => {
  it("matches the factory globs and the always-risky paths", () => {
    expect(
      riskCategoriesFor(factory, [
        "app/Services/Billing/Invoice.php",
        ".github/workflows/ci.yml",
      ]).toSorted(),
    ).toEqual([".github", "dinero"]);
    expect(riskCategoriesFor(factory, ["database/migrations/2026_add.php"])).toEqual([
      "migraciones",
    ]);
  });
});

describe("actionScript", () => {
  const target = { repo: "AAN-Solutions/punto", number: 42 };

  it("approves as the PC's gh user", () => {
    expect(actionScript("aprobar", target)).toBe(
      "gh pr review 42 -R 'AAN-Solutions/punto' --approve",
    );
  });

  it("merges only through pr-merge-green on aan-vps", () => {
    expect(actionScript("fusionar", target)).toContain("vps-agent");
    expect(actionScript("fusionar", target)).toContain(
      "pr-merge-green --enqueue 42 AAN-Solutions/punto",
    );
  });

  it("retries by taking agent:review off, then on", () => {
    const script = actionScript("reintentar", target);
    expect(script.indexOf("--remove-label agent:review")).toBeLessThan(
      script.indexOf("--add-label agent:review"),
    );
  });

  it("answers on the right kind of item, and resumes the factory", () => {
    expect(actionScript("responder", target, "Usa Azul")).toContain("gh pr comment 42");
    expect(actionScript("responder", { ...target, kind: "issue" }, "Usa Azul")).toContain(
      "gh issue comment 42",
    );
    expect(actionScript("reanudar", target, "Usa Azul")).toContain("--add-label agent:implement");
    expect(actionScript("decide-agente", target)).toContain("Decide tú");
    expect(() => actionScript("responder", target, " ")).toThrow();
  });

  it("refuses to close without a reason", () => {
    expect(() => actionScript("cerrar", target, "  ")).toThrow();
    expect(actionScript("cerrar", target, "ya está en main")).toContain("--comment");
  });
});

describe("answerOptions", () => {
  it("finds lettered and numbered options", () => {
    expect(
      answerOptions("Opciones:\n**A)** Mantener el campo\n- B) Borrarlo").map((o) => o.key),
    ).toEqual(["A", "B"]);
    expect(answerOptions("1. Subir el precio\n2. Dejarlo igual").map((o) => o.key)).toEqual([
      "1",
      "2",
    ]);
  });

  it("offers no buttons for a single line or plain prose", () => {
    expect(answerOptions("A) Solo una opción")).toEqual([]);
    expect(answerOptions("¿Seguimos con Stripe o con Azul?")).toEqual([]);
  });
});

describe("stopKind", () => {
  it("names the factory's failure reasons", () => {
    expect(
      stopKind({ body: "<!-- factory:conflict head=abc -->\nconflicto", at: "x" }, [
        "agent:blocked",
      ]).reason,
    ).toBe("conflicto");
    expect(stopKind(null, ["needs-a-human"]).kind).toBe("responder");
    expect(stopKind(null, ["agent:blocked"]).reason).toBe("sin-causa");
  });
});

describe("helpers", () => {
  it("names a screenshot's cache file the same way every time", () => {
    const url = "https://github.com/AAN-Solutions/punto/blob/abc1234/docs/a.png";
    expect(imageCacheName(url)).toBe(imageCacheName(url));
    expect(imageCacheName(url)).toMatch(/^img-[0-9a-f]{8}\.b64$/);
  });

  it("gives a way out per kind of failing check", () => {
    expect(failureHint("pest")).toContain("test");
    expect(failureHint("oxlint")).toContain("lint");
  });
});
